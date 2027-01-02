import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkerRequest, WorkerResponse } from "./worker";

async function gzipBytes(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
	const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.resetModules();
});

describe("dictation worker", () => {
	it("downloads, caches, detects language, biases context, and transcribes via WASM exports", async () => {
		const posted: WorkerResponse[] = [];
		const listeners: ((event: MessageEvent) => void)[] = [];
		const cacheStore = new Map<string, Uint8Array>();

		const memory = new WebAssembly.Memory({ initial: 6 });
		let bump = 1024;
		let nextCalls = 0;
		let contextSeen = "";
		let pushedSamples = 0;
		const decoder = new TextDecoder();
		const encoder = new TextEncoder();

		function readCStr(ptr: number) {
			const bytes = new Uint8Array(memory.buffer);
			let end = ptr;
			while (bytes[end] !== 0) end++;
			return decoder.decode(bytes.subarray(ptr, end));
		}
		function writeCStr(ptr: number, value: string) {
			const encoded = encoder.encode(`${value}\0`);
			new Uint8Array(memory.buffer).set(encoded, ptr);
		}

		const fakeExports = {
			memory,
			tinyasr_alloc: (n: number) => {
				const ptr = bump;
				bump += Math.max(16, Math.ceil(n / 16) * 16);
				return ptr;
			},
			tinyasr_dealloc: () => undefined,
			tinyasr_load: () => 101,
			tinyasr_free: () => undefined,
			tinyasr_file_new: () => 202,
			tinyasr_file_set_context: (_file: number, titlePtr: number) => {
				contextSeen = readCStr(titlePtr);
			},
			tinyasr_file_push: (_file: number, _pcmPtr: number, samples: number) => {
				pushedSamples = samples;
			},
			tinyasr_file_finish: () => undefined,
			tinyasr_file_next: () => {
				if (nextCalls++ > 0) return 0;
				const ptr = bump;
				const json = JSON.stringify([{ text: "..." }, { text: "Hello" }, { text: "Bengaluru" }, { text: ".", join: true }]);
				bump += json.length + 16;
				writeCStr(ptr, json);
				return ptr;
			},
			tinyasr_file_free: () => undefined,
			tinylid_load: () => 303,
			tinylid_set_vad: () => 0,
			tinylid_detect: (...args: number[]) => {
				const langOut = args[4] ?? 0;
				const pOut = args[6] ?? 0;
				writeCStr(langOut, "en");
				new DataView(memory.buffer).setFloat32(pOut, 0.92, true);
				return 1;
			},
		};

		const gz = await gzipBytes(new Uint8Array([1, 2, 3, 4]));
		vi.stubGlobal("postMessage", (msg: WorkerResponse) => posted.push(msg));
		vi.stubGlobal("addEventListener", (type: string, fn: (event: MessageEvent) => void) => {
			if (type === "message") listeners.push(fn);
		});
		vi.stubGlobal("caches", {
			open: () =>
				Promise.resolve({
					match: (url: string) => {
						const hit = cacheStore.get(url);
						return Promise.resolve(hit ? new Response(new Uint8Array(hit)) : undefined);
					},
					put: async (url: string, res: Response) => {
						cacheStore.set(url, new Uint8Array(await res.arrayBuffer()));
					},
					delete: (url: string) => Promise.resolve(cacheStore.delete(url)),
				}),
		});
		vi.stubGlobal("WebAssembly", {
			Memory: WebAssembly.Memory,
			instantiate: () => Promise.resolve({ instance: { exports: fakeExports } }),
		});
		vi.stubGlobal("fetch", (url: string) => {
			if (url.endsWith(".wasm")) return Promise.resolve(new Response(new Uint8Array([0, 97, 115, 109])));
			return Promise.resolve(new Response(gz, { headers: { "content-length": String(gz.byteLength) } }));
		});

		await import("./worker");
		const dispatch = (req: WorkerRequest) => {
			const event = new MessageEvent("message", { data: req });
			for (const listener of listeners) listener(event);
		};

		dispatch({ id: 1, type: "preload", fallbackLang: "en", modelsBaseUrl: "https://models.test" });
		await vi.waitFor(() => expect(posted.some((m) => m.id === 1 && m.type === "ok")).toBe(true));
		expect(posted.some((m) => m.type === "progress")).toBe(true);

		dispatch({
			id: 2,
			type: "transcribe",
			pcm: new Float32Array([0.1, -0.1, 0.2]),
			candidates: ["en", "hi"],
			fallbackLang: "en",
			context: "Priya Nair, Shishughar",
			modelsBaseUrl: "https://models.test",
		});
		await vi.waitFor(() => expect(posted.some((m) => m.id === 2 && m.type === "ok")).toBe(true));
		const answer = posted.find((m) => m.id === 2 && m.type === "ok");
		expect(answer).toEqual({ id: 2, type: "ok", text: "Hello Bengaluru.", lang: "en", confident: true });
		expect(contextSeen).toBe("Priya Nair, Shishughar");
		expect(pushedSamples).toBe(3 + 6_400 + 16_000);
	});
});
