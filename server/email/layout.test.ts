import { assert, describe, it } from "vitest";
import * as Mailer from "./Mailer.ts";
import { renderSafeMarkdown, safeHref } from "./layout.ts";

describe("email base layout and templates", () => {
	it("escapes user, admin, team, URL, and brand strings while preserving apostrophes", () => {
		const email = Mailer.scheduleRunEmail(
			"ada@example.org",
			{
				title: "Morning <digest>",
				status: "done",
				at: "Fri, 11 Dec 2026, 08:00 UTC",
				url: "https://chat.example.com/?settings=schedules&schedule=s1",
				reply: "Here is your digest: <script>alert('x')</script> & more.",
			},
			`Acme <AI> & "Co"`,
		);

		assert.include(email.html, "Morning &lt;digest&gt;");
		assert.include(email.html, "Acme &lt;AI&gt; &amp; &quot;Co&quot;");
		assert.include(email.html, 'href="https://chat.example.com/?settings=schedules&amp;schedule=s1"');
		assert.include(email.html, "Here is your digest: &lt;script&gt;alert('x')&lt;/script&gt; &amp; more.");
		assert.notInclude(email.html, "<script>");
	});

	it("blocks non-http/mailto protocols in generated links", () => {
		assert.strictEqual(safeHref("javascript:alert(1)"), "#");
		assert.strictEqual(safeHref("data:text/html,<script>"), "#");
		assert.strictEqual(safeHref("https://chat.example.com/sign-in?a=1&b=2"), "https://chat.example.com/sign-in?a=1&amp;b=2");
		assert.strictEqual(safeHref("mailto:admin@example.com"), "mailto:admin@example.com");
	});

	it("renders OTP email with the code and sign-in link in both HTML and plain text", () => {
		const url = "https://chat.example.com/api/auth/magic-link/verify?token=secret-token-value";
		const email = Mailer.signInEmail("alex@example.com", "482916", url, "Acme AI");

		assert.include(email.subject, "482916");
		assert.include(email.subject, "Acme AI");
		assert.include(email.html, "482916");
		assert.include(email.html, `href="${url}"`);
		assert.include(email.text, "482916");
		assert.include(email.text, url);
	});

	it("includes failure reasons and timestamps in schedule emails", () => {
		const failed = Mailer.scheduleRunEmail("alex@example.com", {
			title: "Nightly summary",
			status: "failed",
			at: "Fri, 11 Dec 2026, 02:00 UTC",
			url: "https://chat.example.com/?settings=schedules",
			reason: "Daily credit limit reached.",
		});

		assert.include(failed.html, "Nightly summary");
		assert.include(failed.html, "Fri, 11 Dec 2026, 02:00 UTC");
		assert.include(failed.html, "Daily credit limit reached.");
		assert.include(failed.html, 'href="https://chat.example.com/?settings=schedules"');

		const done = Mailer.scheduleRunEmail("alex@example.com", {
			title: "Morning brief",
			status: "done",
			at: "Fri, 11 Dec 2026, 08:00 UTC",
			url: "https://chat.example.com/?t=abc",
		});
		assert.include(done.html, "Morning brief");
		assert.include(done.html, "Fri, 11 Dec 2026, 08:00 UTC");
		assert.include(done.html, 'href="https://chat.example.com/?t=abc"');
	});

	it("renders safe Markdown including formatted links, parenthesized URLs, ordered list start numbers, wrapping, and byte budgets", () => {
		const md = renderSafeMarkdown(
			"### Summary\n\n- **Merged**: [`fix-smtp`](https://example.com/pr/42) and [**Release notes**](https://example.com/releases/v1_(stable))\n- Bad link: [click](javascript:alert(1))\n\n3. Deploy\n4. Verify\n\n<img src=x onerror=alert(1)>",
		);
		assert.isFalse(md.truncated);
		assert.include(md.html, "<h3");
		assert.include(md.html, "overflow-wrap:anywhere");
		assert.include(md.html, "<ul");
		assert.include(md.html, '<ol start="3"');
		assert.include(md.html, "<strong");
		assert.include(md.html, "<code");
		assert.include(md.html, 'href="https://example.com/pr/42"');
		assert.include(md.html, ">fix-smtp</code></a>");
		assert.include(md.html, ">Release notes</strong></a>");
		assert.notInclude(md.html, "**Release notes**");
		assert.notInclude(md.html, "\u0000");
		assert.include(md.html, 'href="https://example.com/releases/v1_(stable)"');
		assert.notInclude(md.html, "release</a>)");
		assert.notInclude(md.html, "javascript:");
		assert.notInclude(md.html, "<img");
		assert.include(md.html, "&lt;img src=x onerror=alert(1)&gt;");

		// Multi-line line cap: 400 lines of "`a`\n" stops at the 24-line limit.
		const multiLine = Mailer.scheduleRunEmail("alex@example.com", {
			title: "Heavy output",
			status: "done",
			at: "Fri, 11 Dec 2026, 08:00 UTC",
			url: "https://chat.example.com/?t=abc",
			reply: "`a`\n".repeat(400),
		});
		assert.isBelow(Buffer.byteLength(multiLine.html, "utf8"), 30_000);
		assert.include(multiLine.html, "Preview shortened. Open the chat to read the full reply.");

		// Single-block byte budget: strips recognized Markdown while preserving literal `*.ts`, `2**3`, and `x ** 2`.
		const singleBlock = renderSafeMarkdown(`Review *.ts files; compute 2**3 and x ** 2. ${"`a` ".repeat(100)}`);
		assert.isTrue(singleBlock.truncated);
		assert.isBelow(Buffer.byteLength(singleBlock.html, "utf8"), 4_000);
		assert.include(singleBlock.html, "Review *.ts files; compute 2**3 and x ** 2.");
		assert.notInclude(singleBlock.html, "`");

		// Emoji / surrogate pairs are never split in half during truncation.
		const emojiReply = renderSafeMarkdown("🚀 ".repeat(900));
		assert.isTrue(emojiReply.truncated);
		assert.isFalse(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(emojiReply.html));

		// Truncating inside a long bold, inline-code, or Markdown link span never leaks raw delimiters,
		// and a cut inline-code span stays literal code (never parses `[a](url)` or `**y**` as Markdown).
		const cutBold = renderSafeMarkdown(`**${"word ".repeat(399)}word**`);
		assert.isTrue(cutBold.truncated);
		assert.notInclude(cutBold.html, "**");

		const cutCode = renderSafeMarkdown(`\`[a](https://example.com/x) **y** ${"word ".repeat(400)}\``);
		assert.isTrue(cutCode.truncated);
		assert.include(cutCode.html, "<code");
		assert.notInclude(cutCode.html, "<a ");
		assert.notInclude(cutCode.html, "<strong");
		assert.include(cutCode.html, "[a](https://example.com/x) **y**");
		assert.notInclude(cutCode.html, "`");

		const cutLink = renderSafeMarkdown(`${"x ".repeat(795)}[**bold label**](https://example.com) tail`);
		assert.isTrue(cutLink.truncated);
		assert.notInclude(cutLink.html, "[**");
		assert.notInclude(cutLink.html, "**");

		// Cut immediately after `]` in a link and split closing `**` leave no raw brackets or asterisks.
		const cutAfterBracket = renderSafeMarkdown(`${"word ".repeat(239)}[abc](https://example.com/${"a".repeat(500)})`);
		assert.isTrue(cutAfterBracket.truncated);
		assert.notInclude(cutAfterBracket.html, "[abc]");

		const splitClosingBold = renderSafeMarkdown(`${"word ".repeat(160)}**${"a".repeat(397)}**${"b".repeat(500)}`);
		assert.isTrue(splitClosingBold.truncated);
		assert.notInclude(splitClosingBold.html, "*");

		// Line-count truncation preserves literal `**` on the intact 24th line (e.g. math expressions).
		const lineBounded = renderSafeMarkdown(`${"ok\n".repeat(23)}5 ** 2\nline 25`);
		assert.isTrue(lineBounded.truncated);
		assert.include(lineBounded.html, "5 ** 2");

		// Code-point truncation preserves literal `x ** 2` earlier in the same line and unwraps truncated parenthesized URLs.
		const literalPower = renderSafeMarkdown(`Use x ** 2 here. ${"word ".repeat(400)}`);
		assert.isTrue(literalPower.truncated);
		assert.include(literalPower.html, "Use x ** 2 here.");

		const cutParenUrl = renderSafeMarkdown(`${"word ".repeat(220)}[Release notes](https://example.com/v1_(stable)/${"a".repeat(800)})`);
		assert.isTrue(cutParenUrl.truncated);
		assert.include(cutParenUrl.html, "Release notes");
		assert.notInclude(cutParenUrl.html, "[Release notes](");

		// Complete `*foo*` (even after `x ** 2`), tight exponents `2**3`, `f(*args)`, `terms*`, and `arr[0]` stay intact.
		const cutCompleteItalic = renderSafeMarkdown(`Use x ** 2 here. ${"word ".repeat(315)}*foo* ${"tail ".repeat(20)}`);
		assert.isTrue(cutCompleteItalic.truncated);
		assert.include(cutCompleteItalic.html, "Use x ** 2 here.");
		assert.include(cutCompleteItalic.html, "<em>foo</em>");

		const cutTightExponent = renderSafeMarkdown(`Compute 2**3 and f(*args) now. ${"word ".repeat(400)}`);
		assert.isTrue(cutTightExponent.truncated);
		assert.include(cutTightExponent.html, "2**3");
		assert.include(cutTightExponent.html, "f(*args)");

		const nonCutExponents = renderSafeMarkdown("2**3 and x ** 2 and terms* and Open **PR**s and **API**s");
		assert.include(nonCutExponents.html, "2**3 and x ** 2 and terms*");
		assert.include(nonCutExponents.html, ">PR</strong>s");
		assert.include(nonCutExponents.html, ">API</strong>s");

		const cutWildcard = renderSafeMarkdown(`Review *.ts files before release. ${"word ".repeat(400)}`);
		assert.isTrue(cutWildcard.truncated);
		assert.include(cutWildcard.html, "Review *.ts files before release.");

		const cutArrayIndex = renderSafeMarkdown(`${"word ".repeat(318)}arr[0] ${"tail ".repeat(20)}`);
		assert.isTrue(cutArrayIndex.truncated);
		assert.include(cutArrayIndex.html, "arr[0]");

		// Input NUL characters are stripped so internal placeholders cannot be spoofed and RFC 5322 stays valid.
		const spoofed = renderSafeMarkdown("see \u0000P1\u0000 and `secret` [l](https://example.com)");
		assert.notInclude(spoofed.html, "\u0000");
		assert.strictEqual(spoofed.html.match(/https:\/\/example\.com/g)?.length, 1);
		assert.include(spoofed.html, "see P1 and");
	});

	it("formats singular and plural credits and team roles", () => {
		const one = Mailer.creditAnswerEmail("alex@example.com", "https://chat.example.com", 1);
		assert.include(one.html, "1 credit");
		assert.notInclude(one.html, "1 credits");
		assert.include(one.text, "1 credit");
		assert.notInclude(one.text, "1 credits");

		const many = Mailer.creditAnswerEmail("alex@example.com", "https://chat.example.com", 1200);
		assert.include(many.html, "1,200 credits");

		const member = Mailer.addedToTeamEmail("alex@example.com", "https://chat.example.com", { team: "Product", by: "Maya", role: "member" });
		assert.include(member.html, "Product");
		assert.include(member.html, "Maya");
		assert.include(member.html, "Member");

		const admin = Mailer.addedToTeamEmail("alex@example.com", "https://chat.example.com", { team: "Product", by: "Maya", role: "admin" });
		assert.include(admin.html, "Team admin");
	});

	it("includes admin mailto link and both addresses in email-changed notification", () => {
		const changed = Mailer.emailChangedEmail("old@example.com", "new@example.com", "admin@example.com");
		assert.include(changed.html, 'href="mailto:admin@example.com"');
		assert.include(changed.html, "new@example.com");
		assert.strictEqual(changed.html.match(/old@example\.com/g)?.length, 1);
		assert.include(changed.text, "admin@example.com");
	});

	it("re-renders branding cleanly via applySenderName across all templates", () => {
		const original = Mailer.inviteEmail("alex@example.com", "https://chat.example.com", false, { team: "Product", by: "Maya" });
		const branded = Mailer.applySenderName(original, "Acme Assistant");

		assert.include(branded.subject, "Acme Assistant");
		assert.include(branded.html, "Acme Assistant");
		assert.include(branded.html, "Product");
		assert.notInclude(branded.html, "Ponder Chat");
	});
});
