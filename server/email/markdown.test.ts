import { assert, describe, it } from "vitest";
import { renderSafeMarkdown } from "./markdown.ts";

describe("renderSafeMarkdown edge cases and budgets", () => {
	it("returns empty HTML for blank or NUL-only input", () => {
		assert.deepStrictEqual(renderSafeMarkdown("   \r\n\0\t  "), { html: "", truncated: false });
	});

	it("renders fenced code blocks safely and flags unclosed code fences as truncated", () => {
		const closed = renderSafeMarkdown("```ts\nconst x = a < b && c > d;\n```");
		assert.isFalse(closed.truncated);
		assert.include(closed.html, "<pre");
		assert.include(closed.html, "const x = a &lt; b &amp;&amp; c &gt; d;");

		const unclosed = renderSafeMarkdown("```ts\nconst open = true;");
		assert.isTrue(unclosed.truncated);
		assert.include(unclosed.html, "<pre");
		assert.include(unclosed.html, "const open = true;");
	});

	it("renders blockquotes, hard line breaks, escaped characters, omits hr, and escapes unknown blocks", () => {
		const rendered = renderSafeMarkdown("> Quoted <text>\n\nLine one  \nLine two\n\n---\n\n\\*escaped\\*\n\n| Col |\n| --- |\n| <b>val</b> |");
		assert.isFalse(rendered.truncated);
		assert.include(rendered.html, "Quoted &lt;text&gt;");
		assert.include(rendered.html, "Line one<br>Line two");
		assert.notInclude(rendered.html, "<hr");
		assert.include(rendered.html, "*escaped*");
		assert.include(rendered.html, "&lt;b&gt;val&lt;/b&gt;");
	});

	it("normalizes Unicode bullets, handles default ordered lists, and truncates lists within the code-point budget", () => {
		const normalized = renderSafeMarkdown("• First item\n• Second item\n\n1. Step one\n2. Step two");
		assert.isFalse(normalized.truncated);
		assert.include(normalized.html, "<ul");
		assert.include(normalized.html, "First item");
		assert.include(normalized.html, "<ol ");
		assert.notInclude(normalized.html, 'start="1"');

		const listCut = renderSafeMarkdown("- Alpha beta\n- Gamma delta\n- Epsilon zeta", { maxCodePoints: 14 });
		assert.isTrue(listCut.truncated);
		assert.include(listCut.html, "Alpha beta");
		assert.notInclude(listCut.html, "Epsilon");

		const multiParaItem = renderSafeMarkdown("- First paragraph\n\n  Second paragraph\n\n  Third paragraph", { maxCodePoints: 18 });
		assert.isTrue(multiParaItem.truncated);
		assert.include(multiParaItem.html, "First paragraph");
		assert.notInclude(multiParaItem.html, "Third paragraph");
	});

	it("stops at block boundaries when later blocks exceed the HTML byte budget", () => {
		const multiBlock = renderSafeMarkdown("First paragraph.\n\nSecond paragraph.\n\nThird paragraph.", { maxHtmlBytes: 400 });
		assert.isTrue(multiBlock.truncated);
		assert.include(multiBlock.html, "First paragraph.");
		assert.notInclude(multiBlock.html, "Second paragraph.");
		assert.notInclude(multiBlock.html, "Third paragraph.");
	});

	it("falls back to a plain-text excerpt when a single block exceeds maxHtmlBytes", () => {
		const hugeList = renderSafeMarkdown("- **Item** `code` \\*esc\\* <span>raw</span>\n- Second item\n- Third item", { maxHtmlBytes: 50 });
		assert.isTrue(hugeList.truncated);
		assert.include(hugeList.html, "Item code *esc* &lt;span&gt;raw&lt;/span&gt;");
		assert.notInclude(hugeList.html, "<ul");
		assert.notInclude(hugeList.html, "<strong");

		const hugeCode = renderSafeMarkdown("```txt\nalpha beta gamma\n```", { maxHtmlBytes: 50 });
		assert.isTrue(hugeCode.truncated);
		assert.include(hugeCode.html, "alpha beta gamma");
		assert.notInclude(hugeCode.html, "<pre");
	});

	it("marks truncated when the code-point budget expires before the next block", () => {
		const blockCut = renderSafeMarkdown("# Heading\nNext paragraph never fits.", { maxCodePoints: 7 });
		assert.isTrue(blockCut.truncated);
		assert.include(blockCut.html, "Heading");
		assert.notInclude(blockCut.html, "Next paragraph");
	});
});
