// @vitest-environment happy-dom
import DOMPurify from "dompurify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { finishedSlides, framedDeck, presentedDeck, SLIDE_HEIGHT, SLIDE_WIDTH, slideCount, standaloneDeck } from "./slides";

afterEach(() => {
	vi.restoreAllMocks();
});

describe("web/artifacts/slides", () => {
	it("counts opening section tags case-insensitively", () => {
		expect(slideCount("")).toBe(0);
		expect(slideCount("<p>no slides</p><sections>ignored</sections>")).toBe(0);
		expect(slideCount('<section><h1>One</h1></section><SECTION class="dark"><h2>Two</h2></SECTION>')).toBe(2);
	});

	it("returns only finished slides up to the last closing section tag", () => {
		expect(finishedSlides("<section><h1>Streaming...")).toBe("");
		const html = "<style>h1{color:red}</style><section><h1>1</h1></section><section><h1>2</h1></SECTION><section><h1>3";
		expect(finishedSlides(html)).toBe("<style>h1{color:red}</style><section><h1>1</h1></section><section><h1>2</h1></SECTION>");
	});

	it("delegates slide HTML to DOMPurify with FORCE_BODY and style tags, and wraps with CSP and target=_blank", () => {
		// DOMPurify 3.4 does not support happy-dom's NodeIterator; verify our contract with DOMPurify and our own CSP/base wrapper.
		const sanitizeSpy = vi.spyOn(DOMPurify, "sanitize").mockReturnValue("<section><h1>Clean</h1></section>");
		const raw = "<section><h1>Raw</h1></section>";
		const out = framedDeck(raw);
		expect(sanitizeSpy).toHaveBeenCalledWith(raw, { FORCE_BODY: true, ADD_TAGS: ["style"] });
		expect(out).toContain("<!doctype html>");
		const csp = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";
		expect(out).toContain(csp);
		expect(out.indexOf(csp)).toBeLessThan(out.indexOf("<body>"));
		// A link would otherwise open in the frame, in place of the deck.
		expect(out).toContain('<base target="_blank">');
		expect(out).toContain("<body><section><h1>Clean</h1></section></body>");
		expect(out).not.toContain("Raw");
	});

	it("builds a presented deck through DOMPurify with CSP", () => {
		const sanitizeSpy = vi.spyOn(DOMPurify, "sanitize").mockReturnValue("<section><h1>Present</h1></section>");
		const out = presentedDeck("<section><h1>Input</h1></section>");
		expect(sanitizeSpy).toHaveBeenCalledWith("<section><h1>Input</h1></section>", { FORCE_BODY: true, ADD_TAGS: ["style"] });
		expect(out).toContain("default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:");
		expect(out).toContain("<body><section><h1>Present</h1></section></body>");
	});

	it("builds a standalone downloadable deck with print rules and escaped title", () => {
		vi.spyOn(DOMPurify, "sanitize").mockReturnValue("<section><h1>Deck</h1></section>");
		const out = standaloneDeck("<section><h1>Deck</h1></section>", 'Q1 & "Q2" <Report>');
		expect(out).toContain("<title>Q1 &#38; &#34;Q2&#34; &#60;Report&#62;</title>");
		expect(out).toContain(`@page { size: ${SLIDE_WIDTH}px ${SLIDE_HEIGHT}px; margin: 0; }`);
		expect(out).toContain("@media print");
		expect(out).toContain("break-after: page");
	});
});
