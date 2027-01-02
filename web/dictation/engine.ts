import { decodeToPcm16k } from "./audio";
import { CACHE_NAME, candidatesFor, LID_FILE, MODELS_BASE_URL, packFor, VAD_FILE } from "./models";
import type { WorkerRequest, WorkerResponse } from "./worker";

const LANG_STORAGE_KEY = "ponder:dictation:lang";

export type DownloadProgress = { file: string; loaded: number; total: number };
export type DictationOverride = (audio: Blob, context: string) => Promise<string>;

declare global {
	interface Window {
		__ponderDictationTranscribe?: DictationOverride;
	}
}

type Pending = {
	resolve: (value: WorkerResponse & { type: "ok" }) => void;
	reject: (error: Error) => void;
	onProgress?: (progress: DownloadProgress) => void;
};

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, Pending>();

function getWorker() {
	if (worker) return worker;
	const created = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
	created.addEventListener("message", (event: MessageEvent<WorkerResponse>) => {
		const message = event.data;
		const entry = pending.get(message.id);
		if (!entry) return;
		if (message.type === "progress") {
			entry.onProgress?.({ file: message.file, loaded: message.loaded, total: message.total });
			return;
		}
		pending.delete(message.id);
		if (message.type === "ok") entry.resolve(message);
		else entry.reject(new Error(message.message));
	});
	created.addEventListener("error", () => {
		worker = null;
		for (const entry of pending.values()) entry.reject(new Error("Speech engine stopped unexpectedly. Try again."));
		pending.clear();
	});
	worker = created;
	return created;
}

function send(request: WorkerRequest, transfer: Transferable[] = [], onProgress?: (progress: DownloadProgress) => void) {
	return new Promise<WorkerResponse & { type: "ok" }>((resolve, reject) => {
		pending.set(request.id, { resolve, reject, onProgress });
		getWorker().postMessage(request, transfer);
	});
}

function savedLanguage(): string | null {
	try {
		return localStorage.getItem(LANG_STORAGE_KEY);
	} catch {
		return null;
	}
}

function saveLanguage(lang: string) {
	try {
		localStorage.setItem(LANG_STORAGE_KEY, lang);
	} catch {
		// Private browsing or blocked storage: skip persistence.
	}
}

function currentCandidates() {
	const primary = navigator.language !== "" ? navigator.language : "en";
	const browserLangs = navigator.languages.length > 0 ? navigator.languages : [primary];
	const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
	const last = savedLanguage();
	const candidates = candidatesFor(browserLangs, last, timeZone);
	const fallbackLang = packFor(last ?? browserLangs[0])?.code ?? "en";
	return { candidates, fallbackLang };
}

/** True when VAD, tinylid, and the likely language pack are already cached in this browser. */
export async function isModelCached(): Promise<boolean> {
	if (typeof window !== "undefined" && window.__ponderDictationTranscribe) return true;
	if (typeof caches === "undefined") return false;
	try {
		const { fallbackLang } = currentCandidates();
		const pack = packFor(fallbackLang) ?? packFor("en");
		if (!pack) return false;
		const cache = await caches.open(CACHE_NAME);
		const hits = await Promise.all([VAD_FILE, LID_FILE, pack.file].map((file) => cache.match(`${MODELS_BASE_URL}/${file}`)));
		return hits.every((hit) => hit !== undefined);
	} catch {
		return false;
	}
}

/** Downloads and loads WASM + the user's likely language pack before recording begins. */
export function warmUp(onProgress?: (progress: DownloadProgress) => void): Promise<void> {
	if (typeof window !== "undefined" && window.__ponderDictationTranscribe) return Promise.resolve();
	const { fallbackLang } = currentCandidates();
	return send({ id: nextId++, type: "preload", fallbackLang }, [], onProgress).then(() => undefined);
}

/** Decodes the recording to 16 kHz PCM and transcribes it locally inside the Web Worker. */
export async function transcribeAudio(audio: Blob, context: string, onProgress?: (progress: DownloadProgress) => void): Promise<string> {
	if (typeof window !== "undefined" && window.__ponderDictationTranscribe) {
		return window.__ponderDictationTranscribe(audio, context);
	}
	const pcm = await decodeToPcm16k(audio);
	if (pcm.length === 0) return "";
	const { candidates, fallbackLang } = currentCandidates();
	const answer = await send({ id: nextId++, type: "transcribe", pcm, candidates, fallbackLang, context }, [pcm.buffer], onProgress);
	if (answer.confident === true && answer.lang != null && answer.lang !== "") saveLanguage(answer.lang);
	return answer.text ?? "";
}
