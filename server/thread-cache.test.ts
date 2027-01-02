import { brotliDecompressSync, gunzipSync } from "node:zlib";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import { Hono } from "hono";
import { afterAll, describe, expect, it } from "vitest";
import * as ThreadCache from "./thread-cache.ts";
import { acceptedEncodings } from "./thread-cache.ts";
import * as Threads from "./threads/Threads.ts";
import * as ThreadRuns from "./workflow/runs.ts";

describe("acceptedEncodings", () => {
	it("takes what a browser names", () => {
		const takes = acceptedEncodings("gzip, deflate, br, zstd");
		expect([takes("br"), takes("gzip"), takes("identity")]).toEqual([true, true, false]);
	});

	it("refuses an encoding with a quality of 0", () => {
		const takes = acceptedEncodings("gzip, br;q=0");
		expect([takes("br"), takes("gzip")]).toEqual([false, true]);
	});

	it("reads names and qualities in any case and spacing, and * for the rest", () => {
		expect(acceptedEncodings("GZIP ; Q=0.5")("gzip")).toBe(true);
		expect(acceptedEncodings("*")("br")).toBe(true);
		expect(acceptedEncodings("*, br;q=0")("br")).toBe(false);
		expect(acceptedEncodings("")("gzip")).toBe(false);
	});
});

describe("threadResponse", () => {
	type World = { version: Option.Option<Threads.ThreadVersion>; run: Option.Option<ThreadRuns.ThreadRun>; loads: number };
	const world: World = { version: Option.none(), run: Option.none(), loads: 0 };
	const layer = Layer.mergeAll(
		ThreadCache.layer,
		Layer.mock(Threads.Threads)({
			version: () => Effect.sync(() => world.version),
			loadJson: () => Effect.sync(() => (world.loads++, '[{"id":"m1"}]')),
		}),
		Layer.mock(ThreadRuns.ThreadRuns)({ latest: () => Effect.sync(() => world.run) }),
	);
	const runtime = ManagedRuntime.make(layer);
	const app = new Hono().get("/:id", (c) => runtime.runPromise(ThreadCache.threadResponse(c, c.req.param("id"), "o1")));
	const get = (id: string, headers: Record<string, string> = {}) => app.request(`/${id}`, { headers });
	afterAll(() => runtime.dispose());

	it("answers a thread not saved yet with no messages, never cached", async () => {
		const response = await get("t0");
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(await response.json()).toEqual({ messages: [], running: false });
	});

	it("gives brotli, gzip made once, or plain JSON, and a 304 for the same version", async () => {
		world.version = Option.some({ updatedAt: new Date(1_000), workspaceId: "w1" });
		world.run = Option.some({ threadId: "t1", runId: "r1", model: "m", finished: true, cancelled: false, failed: true, continued: null });
		const br = await get("t1", { "Accept-Encoding": "br, gzip" });
		const etag = br.headers.get("etag");
		expect(etag).toBe('"1000-failed-ww1"');
		expect(br.headers.get("content-encoding")).toBe("br");
		const body: unknown = JSON.parse(brotliDecompressSync(Buffer.from(await br.arrayBuffer())).toString());
		expect(body).toEqual({ messages: [{ id: "m1" }], running: false, failed: true, workspaceId: "w1" });

		const gzip = await get("t1", { "Accept-Encoding": "gzip" });
		expect(gzip.headers.get("content-encoding")).toBe("gzip");
		expect(gunzipSync(Buffer.from(await gzip.arrayBuffer())).toString()).toBe(JSON.stringify(body));
		const again = await get("t1", { "Accept-Encoding": "gzip" });
		expect(again.headers.get("content-encoding")).toBe("gzip");

		const plain = await get("t1");
		expect(plain.headers.get("content-encoding")).toBeNull();
		expect(await plain.json()).toEqual(body);
		expect(world.loads).toBe(1);

		expect((await get("t1", { "If-None-Match": `W/${etag}, "other"` })).status).toBe(304);

		world.run = Option.some({ threadId: "t1", runId: "r2", model: "m", finished: false, cancelled: false, failed: false, continued: null });
		world.version = Option.some({ updatedAt: new Date(2_000), workspaceId: null });
		expect((await get("t1")).headers.get("etag")).toBe('"2000-running"');
	});
});

describe("ThreadCache", () => {
	it("forgets a thread, and evicts the least recently used past its size", async () => {
		const big = "a".repeat(40 * 1024 * 1024);
		let made = 0;
		const body = (text: string) => Effect.sync(() => (made++, text));
		await Effect.runPromise(
			Effect.gen(function* () {
				const cache = yield* ThreadCache.ThreadCache;
				const first = yield* cache.entry("t1", "v1", body(big));
				// The gzip of an entry that is no longer kept is not counted.
				yield* cache.forget("t1");
				yield* cache.forget("t1");
				yield* cache.gzip("t1", first);
				yield* cache.entry("t1", "v1", body(big));
				yield* cache.entry("t2", "v1", body(big));
				// t1 went first: it is made again.
				yield* cache.entry("t1", "v1", body(big));
				expect(made).toBe(4);
				yield* cache.entry("t1", "v1", body(big));
				expect(made).toBe(4);
			}).pipe(Effect.provide(ThreadCache.layer)),
		);
	}, 30_000);
});
