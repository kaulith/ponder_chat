import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";
import { AUTO_MODEL_ID, isAuto } from "./auto-model.ts";
import { ARTIFACT_CDNS } from "./cdns.ts";
import { COMPONENT_NAMES, genuiLibrary, genuiPrompt, SHOW_UI } from "./genui.ts";
import { closeOpenCalls } from "./open-calls.ts";
import { keptMode, latestWebChoice, webChoiceOf, webModeFor } from "./web-mode.ts";

describe("shared security and model invariants", () => {
	it("only allows HTTPS origins in ARTIFACT_CDNS", () => {
		expect(ARTIFACT_CDNS.length).toBeGreaterThan(0);
		expect(ARTIFACT_CDNS.every((cdn) => cdn.startsWith("https://"))).toBe(true);
	});

	it("distinguishes the Auto model ID from concrete model IDs", () => {
		expect(isAuto(AUTO_MODEL_ID)).toBe(true);
		expect(isAuto("openai/gpt")).toBe(false);
	});
});

describe("web mode resolution", () => {
	it("parses valid web choices and ignores malformed metadata", () => {
		expect(webChoiceOf(undefined)).toBeUndefined();
		expect(webChoiceOf("search")).toBeUndefined();
		expect(webChoiceOf({})).toBeUndefined();
		expect(webChoiceOf({ web: "everything" })).toBeUndefined();
		expect(webChoiceOf({ web: "off" })).toEqual({ web: "off" });
		expect(webChoiceOf({ web: "research", keep: "search" })).toEqual({ web: "research", keep: "search" });
		expect(webChoiceOf({ web: "research", keep: "research" })).toEqual({ web: "research" });
	});

	it("uses the latest user message choice, defaults to search, and falls back after one-shot research", () => {
		const messages = [
			{ role: "user", metadata: { web: "off" } },
			{ role: "assistant", metadata: { web: "research" } },
		];
		expect(latestWebChoice(messages)).toEqual({ web: "off" });
		expect(webModeFor(messages)).toBe("off");
		expect(latestWebChoice([{ role: "assistant" }])).toBeUndefined();
		expect(webModeFor([{ role: "user" }])).toBe("search");
		expect(keptMode({ web: "research" }, "off")).toBe("off");
		expect(keptMode({ web: "research", keep: "search" }, "off")).toBe("search");
		expect(keptMode({ web: "search" }, "off")).toBe("search");
	});
});

describe("closeOpenCalls", () => {
	const reply = (parts: unknown[]): UIMessage => ({ id: "a1", role: "assistant", parts: parts as UIMessage["parts"] });

	it("denies unanswered approvals, errors unanswered questions and cut-off calls, and preserves completed parts", () => {
		const user: UIMessage = { id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] };
		const messages = [
			user,
			reply([
				{ type: "text", text: "Let me check." },
				{ type: "tool-web_fetch", toolCallId: "c1", state: "approval-requested", input: {}, approval: { id: "ap1" } },
				{ type: "tool-run_python", toolCallId: "c2", state: "input-streaming", input: {} },
				{ type: "tool-run_python", toolCallId: "c3", state: "input-available", input: {} },
				{ type: "tool-web_search", toolCallId: "c4", state: "output-available", input: {}, output: [] },
				{ type: "tool-ask_user", toolCallId: "c5", state: "input-available", input: {} },
			]),
		];
		const closed = closeOpenCalls(messages);
		expect(closed?.[0]).toBe(user);
		const parts = closed?.[1]?.parts ?? [];
		expect(parts[1]).toMatchObject({ state: "output-denied", approval: { id: "ap1", approved: false } });
		expect(parts[2]).toMatchObject({ state: "output-error" });
		expect(parts[3]).toMatchObject({ state: "output-error" });
		expect(parts[5]).toMatchObject({ state: "output-error" });
		for (const idx of [2, 3, 5]) expect((parts[idx] as { errorText?: unknown }).errorText).toBeTypeOf("string");
		expect((parts[1] as { approval?: { reason?: unknown } }).approval?.reason).toBeTypeOf("string");
		expect(parts[4]).toEqual(messages[1]?.parts[4]);
	});

	it("respects custom tool classification callbacks", () => {
		const calls = [
			{ type: "tool-quiz", toolCallId: "c1", state: "input-available", input: {} },
			{ type: "tool-watch", toolCallId: "c2", state: "approval-requested", input: {}, approval: { id: "ap1" } },
		];
		const closed = closeOpenCalls([reply(calls)], (type) => (type === "tool-quiz" ? "question" : "ignore"));
		expect(closed?.[0]?.parts[0]).toMatchObject({ ...calls[0], state: "output-error" });
		expect((closed?.[0]?.parts[0] as { errorText?: unknown } | undefined)?.errorText).toBeTypeOf("string");
		expect(closed?.[0]?.parts[1]).toEqual(calls[1]);
	});

	it("returns null when the last message is from the user or has no open calls", () => {
		expect(closeOpenCalls([])).toBeNull();
		expect(closeOpenCalls([{ id: "u1", role: "user", parts: [] }])).toBeNull();
		expect(closeOpenCalls([reply([{ type: "text", text: "done" }])])).toBeNull();
	});
});

describe("shared/genui", () => {
	it("registers every component and includes SHOW_UI and all component names in the prompt", () => {
		const library = genuiLibrary();
		const prompt = genuiPrompt(library);
		expect(prompt).toContain(SHOW_UI);
		for (const name of COMPONENT_NAMES) expect(prompt).toContain(name);
		expect(genuiPrompt()).toBe(prompt);
	});

	it("uses caller-supplied renderers while still registering all components", () => {
		const Text = { name: "PageText" };
		const library = genuiLibrary({ Text });
		expect(library.root).toBe("Stack");
		expect(Object.keys(library.components).sort()).toEqual([...COMPONENT_NAMES].sort());
		expect(library.components.Text.component).toBe(Text);
	});
});
