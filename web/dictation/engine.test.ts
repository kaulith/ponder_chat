import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkerRequest, WorkerResponse } from "./worker";

const decodeMock = vi.fn<() => Promise<Float32Array<ArrayBuffer>>>(() => Promise.resolve(new Float32Array([0.1, 0.2])));
vi.mock("./audio", () => ({ decodeToPcm16k: decodeMock }));

class FakeWorker {
	static instances: FakeWorker[] = [];
	listeners = new Map<string, ((event: { data: WorkerResponse }) => void)[]>();
	posted: WorkerRequest[] = [];

	constructor() {
		FakeWorker.instances.push(this);
	}

	addEventListener(type: string, listener: (event: { data: WorkerResponse }) => void) {
		const list = this.listeners.get(type) ?? [];
		list.push(listener);
		this.listeners.set(type, list);
	}

	postMessage(request: WorkerRequest) {
		this.posted.push(request);
	}

	emit(type: string, data: WorkerResponse) {
		for (const listener of this.listeners.get(type) ?? []) listener({ data });
	}
}

function activeWorker() {
	const worker = FakeWorker.instances.at(0);
	if (!worker) throw new Error("Expected worker to be created.");
	return worker;
}

afterEach(() => {
	FakeWorker.instances = [];
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

describe("dictation engine", () => {
	it("preloads, forwards download progress, transcribes, and saves confident language", async () => {
		const storage = new Map<string, string>();
		vi.stubGlobal("Worker", FakeWorker);
		vi.stubGlobal("navigator", { languages: ["en-IN"], language: "en-IN" });
		vi.stubGlobal("localStorage", {
			getItem: (key: string) => storage.get(key) ?? null,
			setItem: (key: string, value: string) => void storage.set(key, value),
		});

		const { transcribeAudio, warmUp } = await import("./engine");
		const progress: string[] = [];

		const warming = warmUp((p) => progress.push(p.file));
		const worker = activeWorker();
		const preloadReq = worker.posted[0];
		expect(preloadReq.type).toBe("preload");
		worker.emit("message", { id: preloadReq.id, type: "progress", file: "en-ru-uk.tzf.gz", loaded: 10, total: 100 });
		worker.emit("message", { id: preloadReq.id, type: "ok" });
		await warming;
		expect(progress).toEqual(["en-ru-uk.tzf.gz"]);

		const pending = transcribeAudio(new Blob([new Uint8Array([1, 2])]), "Priya Nair, Shishughar");
		await vi.waitFor(() => expect(worker.posted.length).toBe(2));
		const transcribeReq = worker.posted[1];
		expect(transcribeReq.type).toBe("transcribe");
		worker.emit("message", { id: transcribeReq.id, type: "ok", text: "Hello from Bengaluru.", lang: "hi", confident: true });
		expect(await pending).toBe("Hello from Bengaluru.");
		expect(storage.get("ponder:dictation:lang")).toBe("hi");
	});
});
