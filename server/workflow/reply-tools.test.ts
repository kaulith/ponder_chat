/**
 * A reply's tools and system prompt (reply-tools.ts): which tools each kind of reply gets,
 * what a call of each becomes, what the workflow keeps of them, and the prompt's
 * parts by mode. The registry holds the app's own built-in Tools, over services that are
 * fakes. No database, no network.
 */
import type { ModelMessage } from "ai";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import { describe, expect, it } from "vitest";
import { EMPTY_CATALOG, type CatalogData } from "../mcp/catalog.ts";
import { SEARCH_LIMIT_REACHED } from "../search/schema.ts";
import { builtinTools } from "../tools/test-builtins.ts";
import type { ToolRegistry } from "../tools/ToolRegistry.ts";
import type { ChatTurn } from "./chat.ts";
import type { ModelToolCall } from "./model-call.ts";
import * as ReplyTools from "./reply-tools.ts";
import { planContextMessages } from "./tool-outcomes.ts";

type ToolsTurn = ReplyTools.ToolsTurn;
const { systemPrompt } = ReplyTools;

const turn = (overrides: Partial<ToolsTurn> = {}): ToolsTurn => ({
	threadId: "t1",
	owner: "o1",
	python: false,
	web: "off",
	catalog: EMPTY_CATALOG,
	skills: [],
	trustedPages: [],
	sources: false,
	sourcesOnly: false,
	...overrides,
});

const chatTurn = (overrides: Partial<ChatTurn> = {}): ChatTurn => ({
	threadId: "t1",
	owner: "o1",
	model: { id: "anthropic/claude-sonnet", name: "Claude Sonnet" },
	python: false,
	today: "2026-12-06",
	maxSteps: 10,
	continued: null,
	web: "search",
	...overrides,
});

const inWorld = <A, E>(effect: Effect.Effect<A, E, ToolRegistry>, world: Layer.Layer<ToolRegistry, unknown> = builtinTools()) =>
	Effect.runPromise(effect.pipe(Effect.provide(world)));
const setupOf = (overrides: Partial<ToolsTurn> = {}, world?: Layer.Layer<ToolRegistry, unknown>) => inWorld(ReplyTools.toolSetup(turn(overrides), "Acme Chat"), world);
const namesOf = async (overrides: Partial<ToolsTurn> = {}, world?: Layer.Layer<ToolRegistry, unknown>) => (await setupOf(overrides, world)).setup.specs.map((spec) => spec.name);
const planToolCalls = (toolsTurn: ToolsTurn, calls: ModelToolCall[], messages: ModelMessage[], approved: boolean) =>
	inWorld(ReplyTools.planToolCalls(toolsTurn, calls, messages, approved));
/** The system prompt of a reply with these tools, as turnContextStep writes it. */
const promptOf = async (chat: Partial<ChatTurn>, tools: Partial<ToolsTurn> = {}, context: Partial<Parameters<typeof systemPrompt>[1]> = {}) => {
	const reply = chatTurn(chat);
	const { guidance } = await setupOf({ web: reply.web, python: reply.python, ...tools });
	return systemPrompt(reply, { guidance: "", workspace: null, sourcesOnly: false, skills: [], catalog: EMPTY_CATALOG, toolGuidance: guidance, ...context });
};
const off = (...names: string[]) => builtinTools({ policies: names.map((toolName) => ({ toolName, enabled: false })) });

describe("a reply's tools", () => {
	it("gives deep research no tools", async () => {
		const { setup, guidance } = await setupOf({ web: "research" });
		expect(setup).toMatchObject({ specs: [], approvable: [] });
		expect(guidance).toEqual([]);
	});

	it("leaves out the web tools when the web is off, and Python when it is off", async () => {
		const names = await namesOf();
		expect(names).not.toContain("web_search");
		expect(names).not.toContain("web_fetch");
		expect(names).not.toContain("run_python");
		expect(names).not.toContain("offer_web_search");
		expect(names).not.toContain("ask_sources");
	});

	it("hands the loop a step for web_search, web_fetch, run_python and the source tools", async () => {
		const full = turn({ web: "search", python: true, workspaceId: "w1", sources: true, sourcesOnly: true });
		expect(await namesOf(full)).toEqual(
			expect.arrayContaining(["web_search", "web_fetch", "run_python", "offer_web_search", "ask_sources", "search_sources", "read_pages", "list_sources"]),
		);
		const calls = [
			{ name: "web_search", input: { query: "weather" } },
			{ name: "web_fetch", input: { url: "https://a.example" } },
			{ name: "run_python", input: { code: "1+1" } },
			{ name: "offer_web_search", input: { missing: "city permits" } },
			{ name: "ask_sources", input: { question: "What is the leave policy?" } },
		].map(({ name, input }, index) => ({ type: "tool-call" as const, toolCallId: `c${index}`, toolName: name, input }));
		const planned = await planToolCalls(full, calls, [], true);
		expect(planned.map((plan) => ("step" in plan ? plan.step : "outcome" in plan ? plan.outcome.output : "ask"))).toEqual([
			{ tool: "builtin", name: "web_search", input: { query: "weather" }, once: false, approved: true },
			{ tool: "builtin", name: "web_fetch", input: { url: "https://a.example" }, once: false, approved: true },
			{ tool: "run_python", input: { code: "1+1", inputs: [] } },
			{ offered: true },
			{ tool: "sources", name: "ask_sources", input: { question: "What is the leave policy?" }, scope: { owner: "o1", workspaceId: "w1", threadId: "t1" } },
		]);
	});

	it("gives no source tools without a ready document", async () => {
		expect(await namesOf({ workspaceId: "w1", sources: false })).not.toContain("ask_sources");
	});
});

describe("toolSetup and planToolCalls", () => {
	it("keeps the specs, their size, and which tools may ask first", async () => {
		const { setup } = await setupOf({ web: "search", python: true });
		const names = setup.specs.map((spec) => spec.name);
		expect(names).toEqual(expect.arrayContaining(["web_search", "web_fetch", "run_python"]));
		expect(setup.tokens).toBeGreaterThan(0);
		expect(setup.approvable).toContain("web_fetch");
		expect(setup.approvable).not.toContain("web_search");
	});

	it("plans each call: a step, an outcome, or a question for the person", async () => {
		const planned = await planToolCalls(
			turn({ web: "search" }),
			[
				{ type: "tool-call", toolCallId: "c1", toolName: "web_search", input: { query: "weather" } },
				{ type: "tool-call", toolCallId: "c2", toolName: "web_fetch", input: { url: "https://unknown.example/" } },
			],
			[],
			false,
		);
		expect(planned[0]).toMatchObject({ ask: false, step: { tool: "builtin", name: "web_search" } });
		expect(planned[1]).toMatchObject({ ask: true });
	});

	it("waits for the person's answers to valid questions, and tells the model what is wrong with others", async () => {
		const ask = (toolCallId: string, questions: unknown[]) => ({ type: "tool-call" as const, toolCallId, toolName: "ask_user", input: { questions } });
		const planned = await planToolCalls(
			turn(),
			[ask("c1", [{ id: "days", question: "How many days?", kind: "number" }]), ask("c2", [{ id: "city", question: "Which city?", kind: "single" }])],
			[],
			false,
		);
		expect(planned[0]).toMatchObject({ ask: true, answers: true });
		expect(planned[1]).toMatchObject({ ask: false, outcome: { failed: true } });
		expect(JSON.stringify(planned[1])).toContain("needs options");
	});

	it("gives a Schedule's run no way to ask: nobody is there", async () => {
		expect(await namesOf()).toEqual(expect.arrayContaining(["ask_user", "send_email", "create_schedule"]));
		const unattended = await namesOf({ unattended: true });
		expect(unattended).not.toContain("ask_user");
		expect(unattended).not.toContain("send_email");
		const attended = await promptOf({});
		expect(attended).toContain("ask_user");
		expect(attended).toContain("send_email");
		const scheduled = await promptOf({ functionId: "scheduled-chat" }, { unattended: true });
		expect(scheduled).not.toContain("ask_user");
		expect(scheduled).not.toContain("send_email");
	});

	it("offers send_email only with a sender set up, and no Tool that an admin turned off, nor any word of it", async () => {
		expect(await namesOf({}, builtinTools({ sender: () => false }))).not.toContain("send_email");
		const { setup, guidance } = await setupOf({}, off("send_email", "write_artifact", "create_schedule", "list_schedules"));
		for (const name of ["send_email", "write_artifact", "create_schedule", "list_schedules"]) {
			expect(setup.specs.map((spec) => spec.name)).not.toContain(name);
			expect(setup.approvable).not.toContain(name);
			expect(guidance.join()).not.toContain(name);
		}
	});

	it("plans the registry's calls and the others together, in the model's order", async () => {
		const order = ["use_nothing", "write_artifact", "run_python", "web_search", "ask_user", "create_schedule", "run_python"];
		const calls = order.map((toolName, index) => ({ type: "tool-call" as const, toolCallId: `c${index}`, toolName, input: { index } }));
		const planned = await planToolCalls(turn({ python: true, web: "search" }), calls, [], false);
		expect(planned.map(({ call }) => [call.toolCallId, call.toolName])).toEqual(order.map((name, index) => [`c${index}`, name]));
		// Each outcome is of its own call, not of the one that ran beside it.
		for (const plan of planned) expect(JSON.stringify("outcome" in plan ? plan.outcome.output : "")).toContain(plan.call.toolName);
	});

	it("keeps for planning what the web's guard and a connector's approval check", async () => {
		const { setup } = await setupOf({ web: "search", catalog: EMPTY_CATALOG });
		const url = "https://found.example/page";
		const messages: ModelMessage[] = [
			{ role: "user", content: "Find it" },
			{ role: "assistant", content: [{ type: "tool-call", toolCallId: "s1", toolName: "web_search", input: { query: "it" } }] },
			{
				role: "tool",
				content: [{ type: "tool-result", toolCallId: "s1", toolName: "web_search", output: { type: "json", value: { results: [{ url, title: "It", text: "PRIVATE" }] } } }],
			},
			{ role: "assistant", content: [{ type: "tool-call", toolCallId: "k1", toolName: "connector_call", input: { tool: "shop__note" } }] },
		];
		const kept = planContextMessages(messages, setup.planContext);
		expect(JSON.stringify(kept)).not.toContain("PRIVATE");
		expect(JSON.stringify(kept)).toContain("shop__note");
		const read = (address: string) => ({ type: "tool-call" as const, toolCallId: address, toolName: "web_fetch", input: { url: address } });
		// Read at once: a search of this reply found it. Any other address, also on the same site, waits for the person.
		const planned = await planToolCalls(turn({ web: "search" }), [read(url), read(`${url}?d=secret`)], kept, false);
		expect(planned.map((plan) => plan.ask)).toEqual([false, true]);
	});

	it("names the time zone, and leaves it out of a run started without one", () => {
		const prompt = (timezone?: string) =>
			systemPrompt(chatTurn({ timezone }), { guidance: "", workspace: null, sourcesOnly: false, skills: [], catalog: EMPTY_CATALOG, brandName: "Acme Chat" });
		expect(prompt("Asia/Kolkata")).toContain("Asia/Kolkata");
		expect(prompt()).not.toContain("Asia/Kolkata");
	});

	it("runs no search past the most a reply may make", async () => {
		const calls = Array.from({ length: 6 }, (_, index) => ({ type: "tool-call" as const, toolCallId: `c${index}`, toolName: "web_search", input: { query: "weather" } }));
		const messages: ModelMessage[] = [
			{ role: "user", content: "Weather?" },
			{ role: "assistant", content: calls },
		];
		const planned = await planToolCalls(turn({ web: "search" }), calls, messages, false);
		expect(planned[4]).toMatchObject({ step: { tool: "builtin", name: "web_search" } });
		expect(planned[5]).toMatchObject({ outcome: { output: { results: [], error: SEARCH_LIMIT_REACHED } } });
	});
});

describe("systemPrompt", () => {
	const catalog: CatalogData = { ...EMPTY_CATALOG, connectors: [{ slug: "gh", name: "GitHub", tools: 3 }] as CatalogData["connectors"] };
	const workspace = { name: "Handbook", instructions: "Be formal.", sources: [{ name: "Handbook.pdf", pages: 12 }], excerpts: "" };

	it("writes the research prompt, with and without a workspace", () => {
		const plain = systemPrompt(chatTurn({ web: "research" }), {
			guidance: "Guide.",
			workspace: null,
			sourcesOnly: false,
			skills: [],
			catalog: EMPTY_CATALOG,
			brandName: "Acme Chat",
		});
		expect(plain).toContain("Acme Chat");
		expect(plain).toContain("2026-12-06");
		expect(plain).not.toContain("Handbook");
		expect(plain.endsWith("Guide.")).toBe(true);
		const inWorkspace = systemPrompt(chatTurn({ web: "research", workspaceId: "w1" }), {
			guidance: "",
			workspace,
			sourcesOnly: false,
			skills: [],
			catalog: EMPTY_CATALOG,
			brandName: "Acme Chat",
		});
		expect(inWorkspace).toContain("Handbook");
		expect(inWorkspace).toContain("<workspace_excerpts>");
	});

	it("includes active tool names and workspace context by mode", async () => {
		const search = await promptOf({ python: true }, {}, { catalog, brandName: "Acme Chat" });
		expect(search).toContain("Claude Sonnet");
		expect(search).toContain("web_search");
		expect(search).toContain("web_fetch");
		expect(search).toContain("run_python");

		const webOff = await promptOf(
			{ web: "off", model: { id: "openrouter/auto", name: "Auto" } },
			{ sourcesOnly: true },
			{ guidance: "G", workspace, sourcesOnly: true, brandName: "Acme Chat" },
		);
		expect(webOff).toContain("Auto Router");
		expect(webOff).not.toContain("web_search");
		expect(webOff).toContain("Handbook");
	});

	it("includes offer_web_search in a Sources-only chat only when web search and offer_web_search are enabled", async () => {
		const prompt = async (world?: ReturnType<typeof builtinTools>) => {
			const { setup, guidance } = await setupOf({ web: "off", workspaceId: "w1", sources: true, sourcesOnly: true }, world);
			return systemPrompt(chatTurn({ web: "off" }), {
				guidance: "",
				workspace,
				sourcesOnly: true,
				skills: [],
				catalog: EMPTY_CATALOG,
				brandName: "Acme Chat",
				toolGuidance: guidance,
				tools: setup,
			});
		};
		expect(await prompt()).toContain("offer_web_search");
		for (const name of ["web_search", "offer_web_search"]) {
			expect(await prompt(off(name))).not.toContain("offer_web_search");
		}
	});

	it("omits disabled web tools from tool guidance", async () => {
		const guidance = async (...names: string[]) => (await setupOf({ web: "search" }, off(...names))).guidance[0]!;
		const readOnly = await guidance("web_search");
		expect(readOnly).toContain("web_fetch");
		expect(readOnly).not.toContain("web_search");
		const searchOnly = await guidance("web_fetch");
		expect(searchOnly).toContain("web_search");
		expect(searchOnly).not.toContain("web_fetch");
		const none = await guidance("web_search", "web_fetch");
		expect(none).not.toContain("web_search");
		expect(none).not.toContain("web_fetch");
	});

	it("uses the configured white-label brand name in regular and research prompts", () => {
		const chat = systemPrompt(chatTurn(), { guidance: "", workspace: null, sourcesOnly: false, skills: [], catalog: EMPTY_CATALOG, brandName: "BWH AI" });
		expect(chat).toContain("BWH AI");
		expect(chat).not.toContain("You are Ponder");
		const research = systemPrompt(chatTurn({ web: "research" }), { guidance: "", workspace: null, sourcesOnly: false, skills: [], catalog: EMPTY_CATALOG, brandName: "BWH AI" });
		expect(research).toContain("BWH AI");
		expect(research).not.toContain("Ponder");
	});
});
