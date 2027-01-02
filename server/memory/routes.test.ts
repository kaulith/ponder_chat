/**
 * /api/memory (routes.ts) on a fake Memory, through Hono as the app mounts it, with the
 * signed-in person set. The app's runtime is the fake's: route.ts runs each handler on it.
 *
 * Also the memory writer (extract.ts) on a fake model.
 */
import { afterAll, assert, describe, it } from "@effect/vitest";
import type { OpenRouterProvider } from "@openrouter/ai-sdk-provider";
import { APICallError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import { Hono } from "hono";
import { vi } from "vitest";
import type { SignedIn } from "../auth/Auth.ts";
import type { SignedInEnv } from "../auth.ts";
import type { MemoryOverview } from "../memory.ts";
import * as PonderConfig from "../config.ts";
import * as OpenRouterKey from "../openrouter/OpenRouterKey.ts";
import { MemoryWriterFailed } from "./errors.ts";
import { makeLlmWriter, readExtractPrompt, type ExtractInput, type GateVerdict } from "./extract.ts";

const app = vi.hoisted(() => ({ runtime: undefined as unknown }));
vi.mock("../runtime/runtime.ts", () => ({ runtime: () => app.runtime }));

const Memory = await import("../memory.ts");
const { memoryApi } = await import("./routes.ts");

type Call = [string, ...unknown[]];
const calls: Call[] = [];
const overview: MemoryOverview = { enabled: true, adapter: "postgres", memories: [], saves: [], prompt: "How it decides" };
const unused = Effect.die("unused");
const fake = Memory.Memory.of({
	forRun: () => unused,
	rememberTurn: () => unused,
	overview: (user) => Effect.sync(() => (calls.push(["overview", user]), overview)),
	update: (user, id, text) => Effect.sync(() => (calls.push(["update", user, id, text]), id === "m1")),
	forget: (user, id) => Effect.sync(() => (calls.push(["forget", user, id]), id === "m1")),
	undo: (user, saveId) => Effect.sync(() => (calls.push(["undo", user, saveId]), saveId === 7 ? Option.some([]) : Option.none())),
	threadSaves: () => unused,
	setup: unused,
});
const runtime = ManagedRuntime.make(Layer.succeed(Memory.Memory, fake));
app.runtime = runtime;
afterAll(() => runtime.dispose());

const server = new Hono<SignedInEnv>()
	.use(async (c, next) => {
		c.set("user", { id: "p1" } as unknown as SignedIn);
		await next();
	})
	.route("/api/memory", memoryApi);

const ask = async (method: string, path: string, body?: unknown, type = "application/json") => {
	calls.length = 0;
	const response = await server.request(path, {
		method,
		...(body !== undefined && { body: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": type } }),
	});
	const answer = (await response.json()) as Record<string, unknown>;
	return { status: response.status, answer };
};

describe("/api/memory", () => {
	it("gives the signed-in person's overview", async () => {
		assert.deepStrictEqual(await ask("GET", "/api/memory"), { status: 200, answer: overview });
		assert.deepStrictEqual(calls, [["overview", "p1"]]);
	});

	it("changes a memory's text, trimmed and cut to 1,000 characters, and answers 404 for one that is not theirs", async () => {
		assert.deepStrictEqual(await ask("PATCH", "/api/memory/m1", { text: `  ${"w".repeat(1_200)}  ` }), { status: 200, answer: { ok: true } });
		assert.deepStrictEqual(calls, [["update", "p1", "m1", "w".repeat(1_000)]]);
		const missing = await ask("PATCH", "/api/memory/m2", { text: "new" });
		assert.strictEqual(missing.status, 404);
		assert.isString(missing.answer.error);
	});

	it("refuses a change with no text, or a body that is not JSON, before the memory is touched", async () => {
		for (const body of [{ text: "   " }, {}, { text: 3 }]) {
			const res = await ask("PATCH", "/api/memory/m1", body);
			assert.strictEqual(res.status, 400);
			assert.isString(res.answer.error);
		}
		const nonJson = await ask("PATCH", "/api/memory/m1", "text=hi", "text/plain");
		assert.strictEqual(nonJson.status, 400);
		assert.isString(nonJson.answer.error);
		const invalidJson = await ask("PATCH", "/api/memory/m1", "{not json", "application/json");
		assert.strictEqual(invalidJson.status, 400);
		assert.isString(invalidJson.answer.error);
		assert.deepStrictEqual(calls, []);
	});

	it("forgets a memory of theirs, and answers 404 for another", async () => {
		assert.deepStrictEqual(await ask("DELETE", "/api/memory/m1"), { status: 200, answer: { ok: true } });
		assert.deepStrictEqual(calls, [["forget", "p1", "m1"]]);
		const missing = await ask("DELETE", "/api/memory/m9");
		assert.strictEqual(missing.status, 404);
		assert.isString(missing.answer.error);
	});

	it("undoes a save by its number, and answers 404 for one that is gone, undone, or not a number", async () => {
		assert.deepStrictEqual(await ask("POST", "/api/memory/saves/7/undo"), { status: 200, answer: { ok: true, operations: [] } });
		assert.deepStrictEqual(calls, [["undo", "p1", 7]]);
		const gone = await ask("POST", "/api/memory/saves/8/undo");
		assert.strictEqual(gone.status, 404);
		assert.isString(gone.answer.error);
		for (const id of ["abc", "1.5", "99999999999999999999"]) {
			const bad = await ask("POST", `/api/memory/saves/${id}/undo`);
			assert.strictEqual(bad.status, 404, id);
			assert.isString(bad.answer.error, id);
			assert.deepStrictEqual(calls, []);
		}
	});
});

const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 5, text: 5, reasoning: 0 } };
const input: ExtractInput = {
	scope: { threadId: "t1", userId: "p1" },
	turn: { user: "I work as a nurse in Pune.", assistant: "Noted." },
	existing: [{ id: "m1", kind: "fact", text: "Lives in Mumbai." }],
	forgotten: ["Has a cat."],
};

/** The writer on a model that answers with `answer`, or throws it. It keeps the prompts it was sent. */
function writerWith(answer: unknown) {
	const prompts: string[] = [];
	const models: string[] = [];
	const model = new MockLanguageModelV4({
		doGenerate: async (options) => {
			prompts.push(JSON.stringify(options.prompt));
			if (answer instanceof Error) throw answer;
			return { content: [{ type: "text", text: JSON.stringify(answer) }], finishReason: { unified: "stop", raw: "stop" }, usage, warnings: [] };
		},
	});
	const provider = ((id: string) => (models.push(id), model)) as unknown as OpenRouterProvider;
	const key = OpenRouterKey.OpenRouterKey.of({ key: Effect.succeed("k"), provider: Effect.succeed(provider), status: unused, check: () => unused, save: () => unused });
	const layer = Layer.mergeAll(
		PonderConfig.layerFromEnv({ PONDER_MEMORY_MODEL: "test/writer", PONDER_MEMORY_GATE_MODEL: "test/gate" }),
		Layer.succeed(OpenRouterKey.OpenRouterKey, key),
	);
	return { prompts, models, layer };
}

const yes: GateVerdict = { save: true, reason: "Worth remembering (90% sure)", refuse: ["a secret"], model: "test/gate" };

describe("the memory writer", () => {
	it.effect("writes the operations from the turn, and drops the ones that miss what they need", () => {
		const { prompts, models, layer } = writerWith({
			summary: "Saved the job, moved the city",
			operations: [
				{ op: "add", id: "", kind: "fact", text: " Works as a nurse. ", quote: " work as a nurse ", reason: "said so" },
				{ op: "add", id: "", kind: "fact", text: "  ", quote: "", reason: "empty" },
				{ op: "update", id: "m1", kind: "fact", text: "Lives in Pune.", quote: "in Pune", reason: "moved" },
				{ op: "update", id: "m1", kind: "fact", text: "", quote: "", reason: "no text" },
				{ op: "update", id: "", kind: "fact", text: "No id", quote: "", reason: "no id" },
				{ op: "forget", id: "m2", kind: "fact", text: "", quote: "", reason: "asked" },
				{ op: "forget", id: "", kind: "fact", text: "", quote: "", reason: "no id" },
			],
		});
		return Effect.gen(function* () {
			const write = yield* makeLlmWriter;
			const decision = yield* write({ ...input, gate: yes });
			assert.deepStrictEqual(decision, {
				summary: "Saved the job, moved the city",
				model: "test/writer",
				operations: [
					{ op: "add", kind: "fact", text: "Works as a nurse.", quote: "work as a nurse", reason: "said so" },
					{ op: "update", id: "m1", text: "Lives in Pune.", quote: "in Pune", reason: "moved" },
					{ op: "forget", id: "m2", reason: "asked" },
				],
			});
			assert.deepStrictEqual(models, ["test/writer"]);
			const [prompt] = prompts;
			for (const data of ["m1", "Has a cat.", "a secret", input.turn.user]) assert.include(prompt, data);
		}).pipe(Effect.provide(layer));
	});

	it.effect("leaves out forgotten memories and gate refusals when absent", () => {
		const { prompts, layer } = writerWith({ summary: "Nothing", operations: [] });
		return Effect.gen(function* () {
			const write = yield* makeLlmWriter;
			yield* write({ ...input, existing: [], forgotten: undefined, gate: { ...yes, refuse: [] } });
			assert.notInclude(prompts[0], "Has a cat.");
			assert.notInclude(prompts[0], "a secret");
		}).pipe(Effect.provide(layer));
	});

	it.effect("fails with the model and the provider's status when the call fails", () => {
		const refused = new APICallError({ message: "rate limited", url: "https://x", requestBodyValues: {}, statusCode: 429, isRetryable: false });
		return Effect.gen(function* () {
			const write = yield* makeLlmWriter.pipe(Effect.provide(writerWith(refused).layer));
			const failed = yield* write({ ...input, gate: yes }).pipe(Effect.flip);
			assert.instanceOf(failed, MemoryWriterFailed);
			assert.strictEqual(failed.model, "test/writer");
			assert.strictEqual(failed.status, 429);

			const broken = yield* makeLlmWriter.pipe(Effect.provide(writerWith(new Error("socket hang up")).layer));
			const noStatus = yield* broken({ ...input, gate: yes }).pipe(Effect.flip);
			assert.instanceOf(noStatus, MemoryWriterFailed);
			assert.strictEqual(noStatus.model, "test/writer");
			assert.isUndefined(noStatus.status);
		});
	});

	it.effect("includes the configured gate and writer models in the read-only prompt summary", () =>
		Effect.gen(function* () {
			const prompt = yield* readExtractPrompt.pipe(Effect.provide(PonderConfig.layerFromEnv({ PONDER_MEMORY_MODEL: "test/writer", PONDER_MEMORY_GATE_MODEL: "test/gate" })));
			assert.include(prompt, "test/gate");
			assert.include(prompt, "test/writer");
		}),
	);
});
