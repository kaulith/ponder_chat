import { describe, expect, it } from "vitest";
import type { DataUIPart, UIDataTypes } from "ai";
import { CITATION_PART, citationPartText } from "./citations.ts";

const citation = (data: unknown): DataUIPart<UIDataTypes> => ({ type: CITATION_PART, data });

describe("citationPartText", () => {
	it("ignores non-citation parts and invalid or blank quotes", () => {
		expect(citationPartText({ type: "data-other", data: {} })).toBeUndefined();
		expect(citationPartText(citation(undefined))).toBeUndefined();
		expect(citationPartText(citation({ text: 42 }))).toBeUndefined();
		expect(citationPartText(citation({ text: "   " }))).toBeUndefined();
	});

	it("escapes markup characters so quoted content cannot break out, truncates oversized quotes, and includes non-blank comments", () => {
		const quoted = citationPartText(citation({ text: "Use <b>bold</b> & more" }));
		expect(quoted?.text).toContain('"quote": "Use \\u003cb\\u003ebold\\u003c/b\\u003e \\u0026 more"');
		expect(quoted?.text).not.toContain("<b>");

		const commented = citationPartText(citation({ text: "x".repeat(9_000), comment: "  Explain this  " }));
		expect(commented?.text).toContain('"comment": "Explain this"');
		expect(commented?.text).not.toContain("x".repeat(8_001));

		const blankComment = citationPartText(citation({ text: "Quote", comment: "  " }));
		expect(blankComment?.text).not.toContain('"comment"');
	});
});
