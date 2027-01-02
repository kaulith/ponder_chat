import { CACHE_NAME, cleanTranscript, chooseLanguage, LID_FILE, MODELS_BASE_URL, packFor, VAD_FILE, WASM_URL } from "./models";

export type WorkerRequest =
	| { id: number; type: "preload"; fallbackLang: string; modelsBaseUrl?: string }
	| { id: number; type: "transcribe"; pcm: Float32Array; candidates: string[]; fallbackLang: string; context: string; modelsBaseUrl?: string };

export type WorkerResponse =
	| { id: number; type: "ok"; text?: string; lang?: string; confident?: boolean }
	| { id: number; type: "error"; message: string }
	| { id: number; type: "progress"; file: string; loaded: number; total: number };

interface TinyAsrExports {
	memory: WebAssembly.Memory;
	tinyasr_alloc(n: number): number;
	tinyasr_dealloc(ptr: number, n: number): void;
	tinyasr_load(asr: number, asrLen: number, vad: number, vadLen: number, err: number, errLen: number): number;
	tinyasr_free(models: number): void;
	tinyasr_file_new(models: number, lang: number, beam: number, err: number, errLen: number): number;
	tinyasr_file_set_context(file: number, title: number, description: number, caption: number, score: number): void;
	tinyasr_file_push(file: number, pcm: number, samples: number): void;
	tinyasr_file_finish(file: number): void;
	tinyasr_file_next(file: number): number;
	tinyasr_file_free(file: number): void;
	tinylid_load(model: number, len: number): number;
	tinylid_set_vad(model: number, vad: number, len: number): number;
	tinylid_detect(model: number, pcm: number, samples: number, candidates: number, langOut: number, langLen: number, pOut: number): number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const inflightDownloads = new Map<string, Promise<Uint8Array<ArrayBuffer>>>();
// Silero VAD needs a short silent baseline before abrupt word onsets and trailing silence to flush 1-word clips.
const LEAD_SILENCE_SAMPLES = 6_400;
const TRAIL_SILENCE_SAMPLES = 16_000;

let wasmExports: TinyAsrExports | null = null;
let vadBytes: Uint8Array<ArrayBuffer> | null = null;
let lidHandle = 0;
let activePackFile: string | null = null;
let activeAsrHandle = 0;
let workQueue: Promise<void> = Promise.resolve();

function emit(message: WorkerResponse) {
	globalThis.postMessage(message);
}

function isTinyAsrExports(value: WebAssembly.Exports): value is WebAssembly.Exports & TinyAsrExports {
	return (
		value.memory instanceof WebAssembly.Memory &&
		typeof value.tinyasr_alloc === "function" &&
		typeof value.tinyasr_load === "function" &&
		typeof value.tinyasr_file_new === "function" &&
		typeof value.tinylid_detect === "function"
	);
}

function mem() {
	if (!wasmExports) throw new Error("Speech engine not loaded.");
	return new Uint8Array(wasmExports.memory.buffer);
}

function withBytes<T>(bytes: Uint8Array, fn: (ptr: number, len: number) => T): T {
	if (!wasmExports) throw new Error("Speech engine not loaded.");
	const ptr = wasmExports.tinyasr_alloc(bytes.byteLength);
	try {
		mem().set(bytes, ptr);
		return fn(ptr, bytes.byteLength);
	} finally {
		wasmExports.tinyasr_dealloc(ptr, bytes.byteLength);
	}
}

function withCStr<T>(value: string, fn: (ptr: number) => T): T {
	const encoded = encoder.encode(`${value}\0`);
	return withBytes(encoded, (ptr) => fn(ptr));
}

function readCStr(ptr: number): string {
	if (ptr === 0) return "";
	const bytes = mem();
	let end = ptr;
	while (bytes[end] !== 0) end++;
	return decoder.decode(bytes.subarray(ptr, end));
}

async function ensureWasm(): Promise<TinyAsrExports> {
	if (wasmExports) return wasmExports;
	const response = await fetch(WASM_URL);
	if (!response.ok) throw new Error(`Could not load speech engine (${response.status}).`);
	const imports = { env: { now: () => performance.now() / 1000 } };
	const instantiated = await WebAssembly.instantiate(await response.arrayBuffer(), imports);
	if (!isTinyAsrExports(instantiated.instance.exports)) throw new Error("Invalid speech engine binary.");
	wasmExports = instantiated.instance.exports;
	return wasmExports;
}

async function openCache(): Promise<Cache | null> {
	if (typeof caches === "undefined") return null;
	try {
		return await caches.open(CACHE_NAME);
	} catch {
		return null;
	}
}

async function readModelBytes(file: string, baseUrl: string, requestId: number): Promise<Uint8Array<ArrayBuffer>> {
	const url = `${baseUrl}/${file}`;
	const cache = await openCache();
	if (cache) {
		const cached = await cache.match(url);
		if (cached) return new Uint8Array(await cached.arrayBuffer());
	}

	const existing = inflightDownloads.get(url);
	if (existing) return existing;

	const download = downloadAndUnpack(url, file, requestId, cache);
	inflightDownloads.set(url, download);
	try {
		return await download;
	} finally {
		inflightDownloads.delete(url);
	}
}

async function downloadAndUnpack(url: string, file: string, requestId: number, cache: Cache | null): Promise<Uint8Array<ArrayBuffer>> {
	const response = await fetch(url);
	if (!response.ok || !response.body) throw new Error(`Could not download speech model (${response.status}).`);
	const total = Number(response.headers.get("content-length") ?? 0);
	const reader = response.body.getReader();
	const chunks: Uint8Array<ArrayBuffer>[] = [];
	let loaded = 0;

	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		chunks.push(new Uint8Array(value));
		loaded += value.byteLength;
		emit({ id: requestId, type: "progress", file, loaded, total });
	}

	const compressed = new Blob(chunks);
	const decompressedStream = compressed.stream().pipeThrough(new DecompressionStream("gzip"));
	const unpacked = new Uint8Array(await new Response(decompressedStream).arrayBuffer());

	if (cache) {
		try {
			await cache.put(url, new Response(unpacked, { headers: { "Content-Type": "application/octet-stream" } }));
		} catch {
			// Storage quota full: keep working from memory without failing dictation.
		}
	}
	return unpacked;
}

async function evictModel(file: string, baseUrl: string) {
	const cache = await openCache();
	if (cache) await cache.delete(`${baseUrl}/${file}`).catch(() => undefined);
}

async function ensureHelpers(baseUrl: string, requestId: number) {
	const ex = await ensureWasm();
	if (!vadBytes) vadBytes = await readModelBytes(VAD_FILE, baseUrl, requestId);
	if (lidHandle === 0) {
		const lidBytes = await readModelBytes(LID_FILE, baseUrl, requestId);
		const handle = withBytes(lidBytes, (ptr, len) => ex.tinylid_load(ptr, len));
		if (handle === 0) {
			await evictModel(LID_FILE, baseUrl);
			throw new Error("Language detector failed to load.");
		}
		const vadStatus = withBytes(vadBytes, (ptr, len) => ex.tinylid_set_vad(handle, ptr, len));
		if (vadStatus !== 0) {
			await evictModel(VAD_FILE, baseUrl);
			vadBytes = null;
			throw new Error("Voice activity detector failed to load.");
		}
		lidHandle = handle;
	}
}

async function ensurePack(file: string, baseUrl: string, requestId: number) {
	const ex = await ensureWasm();
	if (activeAsrHandle !== 0 && activePackFile === file) return activeAsrHandle;
	await ensureHelpers(baseUrl, requestId);
	if (!vadBytes) throw new Error("Voice activity detector missing.");
	const vad = vadBytes;

	const asrBytes = await readModelBytes(file, baseUrl, requestId);
	if (activeAsrHandle !== 0) {
		ex.tinyasr_free(activeAsrHandle);
		activeAsrHandle = 0;
		activePackFile = null;
	}

	const errPtr = ex.tinyasr_alloc(512);
	try {
		const handle = withBytes(asrBytes, (asrPtr, asrLen) => withBytes(vad, (vadPtr, vadLen) => ex.tinyasr_load(asrPtr, asrLen, vadPtr, vadLen, errPtr, 512)));
		if (handle === 0) {
			const detail = readCStr(errPtr);
			await evictModel(file, baseUrl);
			throw new Error(detail !== "" ? detail : "Speech model failed to load.");
		}
		activeAsrHandle = handle;
		activePackFile = file;
		return handle;
	} finally {
		ex.tinyasr_dealloc(errPtr, 512);
	}
}

function detectLanguage(pcm: Float32Array, candidates: string[]): { lang: string; probability: number } | null {
	if (!wasmExports || lidHandle === 0 || pcm.length === 0) return null;
	const ex = wasmExports;
	const pcmBytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
	const langPtr = ex.tinyasr_alloc(32);
	const probPtr = ex.tinyasr_alloc(4);
	try {
		const result = withBytes(pcmBytes, (pcmPtr) => withCStr(candidates.join(","), (candPtr) => ex.tinylid_detect(lidHandle, pcmPtr, pcm.length, candPtr, langPtr, 32, probPtr)));
		if (result !== 1) return null;
		const lang = readCStr(langPtr);
		const probability = new DataView(ex.memory.buffer).getFloat32(probPtr, true);
		return lang !== "" ? { lang, probability } : null;
	} finally {
		ex.tinyasr_dealloc(langPtr, 32);
		ex.tinyasr_dealloc(probPtr, 4);
	}
}

function isWordEntry(value: unknown): value is { text: string; join?: boolean } {
	return typeof value === "object" && value !== null && "text" in value && typeof value.text === "string";
}

function appendWordsJson(parts: string[], rawJson: string) {
	const parsed: unknown = JSON.parse(rawJson);
	if (!Array.isArray(parsed)) return;
	for (let i = 0; i < parsed.length; i++) {
		const entry: unknown = parsed[i];
		if (!isWordEntry(entry)) continue;
		const join = entry.join === true;
		parts.push(parts.length > 0 && !join ? ` ${entry.text}` : entry.text);
	}
}

function transcribePcm(modelsHandle: number, lang: string, pcm: Float32Array, context: string): string {
	if (!wasmExports) throw new Error("Speech engine not loaded.");
	const ex = wasmExports;
	const errPtr = ex.tinyasr_alloc(512);
	let fileHandle = 0;
	try {
		fileHandle = withCStr(lang, (langPtr) => ex.tinyasr_file_new(modelsHandle, langPtr, 4, errPtr, 512));
		if (fileHandle === 0) {
			const detail = readCStr(errPtr);
			throw new Error(detail !== "" ? detail : "Could not start transcription.");
		}
		if (context.trim() !== "") {
			withCStr(context, (titlePtr) => withCStr("", (emptyPtr) => ex.tinyasr_file_set_context(fileHandle, titlePtr, emptyPtr, emptyPtr, 0)));
		}
		const pcmBytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
		withBytes(pcmBytes, (pcmPtr) => ex.tinyasr_file_push(fileHandle, pcmPtr, pcm.length));
		ex.tinyasr_file_finish(fileHandle);

		const parts: string[] = [];
		for (;;) {
			const jsonPtr = ex.tinyasr_file_next(fileHandle);
			if (jsonPtr === 0) break;
			appendWordsJson(parts, readCStr(jsonPtr));
		}
		return cleanTranscript(parts.join(""));
	} finally {
		if (fileHandle !== 0) ex.tinyasr_file_free(fileHandle);
		ex.tinyasr_dealloc(errPtr, 512);
	}
}

function isWorkerRequest(value: unknown): value is WorkerRequest {
	return (
		typeof value === "object" && value !== null && "id" in value && typeof value.id === "number" && "type" in value && (value.type === "preload" || value.type === "transcribe")
	);
}

function padSilence(pcm: Float32Array): Float32Array {
	if (pcm.length === 0) return pcm;
	const padded = new Float32Array(LEAD_SILENCE_SAMPLES + pcm.length + TRAIL_SILENCE_SAMPLES);
	padded.set(pcm, LEAD_SILENCE_SAMPLES);
	return padded;
}

async function handleRequest(req: WorkerRequest) {
	const baseUrl = req.modelsBaseUrl ?? MODELS_BASE_URL;
	try {
		if (req.type === "preload") {
			const pack = packFor(req.fallbackLang) ?? packFor("en");
			if (!pack) throw new Error("No speech pack available.");
			await ensurePack(pack.file, baseUrl, req.id);
			emit({ id: req.id, type: "ok" });
			return;
		}

		await ensureHelpers(baseUrl, req.id);
		const pcm = padSilence(req.pcm);
		const detected = req.candidates.length > 1 ? detectLanguage(pcm, req.candidates) : null;
		const { lang, confident } = chooseLanguage(detected, req.fallbackLang);
		const pack = packFor(lang) ?? packFor("en");
		if (!pack) throw new Error("No speech pack available.");
		const modelsHandle = await ensurePack(pack.file, baseUrl, req.id);
		const text = transcribePcm(modelsHandle, pack.code, pcm, req.context);
		emit({ id: req.id, type: "ok", text, lang: pack.code, confident });
	} catch (error) {
		const message = error instanceof Error ? error.message : "The recording could not be turned into text. Try again.";
		emit({ id: req.id, type: "error", message });
	}
}

globalThis.addEventListener("message", (event: MessageEvent) => {
	if (!isWorkerRequest(event.data)) return;
	const req = event.data;
	workQueue = workQueue.then(() => handleRequest(req));
});
