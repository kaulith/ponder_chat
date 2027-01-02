import { describe, expect, it, vi } from "vitest";

const parts = vi.hoisted(() => {
	const names = [
		"Conversation",
		"ConversationContent",
		"ConversationItem",
		"ConversationScrollButton",
		"Loader",
		"Message",
		"MessageAction",
		"MessageActions",
		"MessageContent",
		"MessageCopyAction",
		"MessageEdit",
		"MessageParts",
		"NamedPages",
		"CitationChip",
		"CiteSelection",
		"CompactionDivider",
		"ReplyFeedback",
		"ReplySourcesButton",
		"SkillChip",
		"ToolContext",
	];
	return Object.fromEntries(names.map((name) => [name, { name }]));
});
vi.mock("./transcript", () => parts);

const module = await import("./transcript-parts");
const { toastsWanted } = await import("./toasts");

describe("transcript-parts", () => {
	it("loads the transcript once, and wants the toasts' host with it", async () => {
		expect(module.transcriptReady.value).toBe(false);
		const loaded = await module.loadTranscript();
		expect(loaded).toBe(await module.loadTranscript());
		expect(module.transcriptReady.value).toBe(true);
		expect(toastsWanted.value).toBe(true);
	});
});
