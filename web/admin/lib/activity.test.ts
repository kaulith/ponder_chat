import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setAppName } from "../../brand";
import type { Activity } from "../api";

vi.mock("frappe-ui", () => ({ dayjs: () => undefined, dialog: {}, toast: {} }));

const { describe: describeEvent } = await import("./activity");

type Fields = Record<string, unknown>;
function event(action: string, before: Fields | null = null, after: Fields | null = null): Activity {
	return { id: 1, action, before, after } as unknown as Activity;
}
const text = (action: string, before: Fields | null = null, after: Fields | null = null) => describeEvent(event(action, before, after));

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date(2026, 10, 20, 12));
	setAppName("Acme AI");
});
afterEach(() => {
	setAppName("");
	vi.useRealTimers();
});

describe("describe", () => {
	it("flags missing targets and humanizes unknown actions safely with null payloads", () => {
		const notFound = text("ban-user", null, { targetNotFound: true });
		expect(notFound.text).toBe("Ban user");
		expect(notFound.details).toHaveLength(1);

		expect(text("stop-impersonating")).toEqual({ text: "Stop impersonating", details: [] });
	});

	it("reports only changed account fields and distinguishes email, name, and other changes", () => {
		const both = text("update-user", { email: "a@x.io", name: "A" }, { email: "b@x.io", name: "B" });
		expect(both.text).toContain("email");
		expect(both.text).toContain("name");
		expect(both.details).toHaveLength(2);
		expect(both.details[0]).toContain("a@x.io → b@x.io");
		expect(both.details[1]).toContain("A → B");

		const nameOnly = text("update-user", { name: "A", email: "a@x.io" }, { name: "B", email: "a@x.io" });
		expect(nameOnly.text).toContain("name");
		expect(nameOnly.text).not.toContain("email");
		expect(nameOnly.details).toHaveLength(1);

		const banned = text("update-user", { banned: false, image: null }, { banned: true });
		expect(banned.details).toHaveLength(1);
		expect(banned.details[0]).toContain("No → Yes");
	});

	it("distinguishes role promotions, demotions, and no-op role updates", () => {
		const unchangedEmpty = text("set-role", {}, {}).text;
		const unchangedAdmin = text("set-role", { role: "admin" }, { role: "admin" }).text;
		const unchangedUser = text("set-role", { role: "user" }, { role: "user" }).text;
		const promoted = text("set-role", { role: "user" }, { role: "user, admin" }).text;
		const demoted = text("set-role", { role: "admin" }, { role: "user" }).text;
		const cleared = text("set-role", {}, { role: null }).text;

		expect(unchangedEmpty).toContain("no change");
		expect(unchangedAdmin).toContain("admin");
		expect(unchangedAdmin).toContain("no change");
		expect(unchangedUser).toContain("user");
		expect(unchangedUser).toContain("no change");
		expect(promoted).not.toContain("no change");
		expect(demoted).toBe(cleared);
		expect(demoted).not.toBe(promoted);
	});

	it("includes non-default ban reasons and expiry dates, and handles unban/sessions/invites", () => {
		const withMeta = text("ban-user", null, { banReason: "Spam", banExpires: "2026-12-01" });
		expect(withMeta.details).toHaveLength(2);
		expect(withMeta.details[0]).toContain("Spam");
		expect(withMeta.details[1]).toContain("1 Dec 2026");

		expect(text("ban-user", null, { banReason: "No reason", banExpires: null }).details).toEqual([]);
		expect(text("unban-user").details).toEqual([]);
		expect(text("revoke-user-sessions").text).not.toBe(text("revoke-user-session").text);

		const invite = text("invite", null, { note: "Hi", dailyCredits: 50, emailed: true });
		expect(invite.details).toHaveLength(3);
		expect(invite.details.join(" ")).toContain("Hi");
		expect(invite.details.join(" ")).toContain("50");
		expect(text("invite", null, {}).details).toEqual([]);
		expect(text("send-invite").text).not.toBe(text("remove-invite").text);
	});

	it("formats credit diffs and signed adjustments", () => {
		expect(text("set-daily-credits", { dailyCredits: null }, { dailyCredits: 250.4 }).details).toEqual(["Default → 250"]);
		expect(text("set-daily-credits", { dailyCredits: 10 }, {}).details).toEqual(["10 → Default"]);
		expect(text("grant-credits", null, { credits: 20 }).details).toEqual(["+20"]);
		expect(text("approve-request", null, { credits: 5.5 }).details).toEqual(["+5.5"]);
		expect(text("decline-request").details).toEqual([]);
	});

	it("reports only changed settings fields and uses the configured brand name", () => {
		const creditsChange = text("update-settings", { defaultDailyCredits: 100, creditsPerUsd: 1000 }, { defaultDailyCredits: 200, creditsPerUsd: 1000 });
		expect(creditsChange.details).toHaveLength(1);
		expect(creditsChange.details[0]).toContain("100 → 200");

		const serverPdf = text("set-pdf-reading", null, { pdfTextOnServer: true }).details[0] ?? "";
		expect(serverPdf).toContain("Acme AI");
		expect(serverPdf).not.toContain("Ponder");
		expect(text("set-pdf-reading", null, { pdfTextOnServer: false }).details[0]).toContain("OpenRouter");

		expect(text("set-compaction-model", { compactionModel: "a" }, { compactionModel: "b" }).details).toEqual(["a → b"]);
		expect(text("set-title-model", { titleModel: "a" }, { titleModel: "b" }).details).toEqual(["a → b"]);
		expect(text("set-suggestions-model", { suggestionsModel: "a" }, { suggestionsModel: "b" }).details).toEqual(["a → b"]);
		expect(text("set-suggestions-chat-model", null, { suggestionsUseChatModel: true }).text).not.toBe(
			text("set-suggestions-chat-model", null, { suggestionsUseChatModel: false }).text,
		);
		expect(text("set-auto-cost-tier", { autoCostTier: "low" }, { autoCostTier: "high" }).details).toEqual(["Low → High"]);
		expect(text("set-auto-cost-tier", {}, { autoCostTier: "weird" }).details).toEqual(["— → weird"]);
		expect(text("set-schedules", null, { schedulesEnabled: true }).text).toContain("on");
		expect(text("set-schedules", null, { schedulesEnabled: false }).text).toContain("off");
		expect(text("set-max-schedules", { maxSchedulesPerUser: 10 }, { maxSchedulesPerUser: 20 }).details).toEqual(["10 → 20"]);
		expect(text("set-timezone", { timezone: "Asia/Kolkata" }, { timezone: "Europe/London" }).details).toEqual(["Asia/Kolkata → Europe/London"]);
		expect(text("set-org-daily-credits", { orgDailyCredits: null }, { orgDailyCredits: 5000 }).details).toEqual(["No limit → 5,000"]);
		expect(text("set-openrouter-key").details).toEqual([]);
	});

	it("describes schedule lifecycle and uses the configured brand name for system pauses", () => {
		expect(text("schedule.created").details).toEqual([]);
		expect(text("schedule.deleted").details).toEqual([]);
		expect(text("schedule.paused", null, { by: "owner" }).details).toEqual([]);

		const modelPause = text("schedule.paused", null, { by: "ponder", reason: "model" });
		expect(modelPause.text).toContain("Acme AI");
		expect(modelPause.text).not.toContain("Ponder");
		expect(modelPause.details).toHaveLength(1);

		const unknownPause = text("schedule.paused", null, { by: "ponder", reason: "mystery" });
		expect(unknownPause.details).toHaveLength(1);
		expect(unknownPause.details[0]).not.toBe(modelPause.details[0]);
	});

	it("describes logo, Microsoft sign-in, and email sign-in diffs", () => {
		expect(text("set-logo", null, { theme: "dark" }).text).toContain("dark");
		expect(text("remove-logo", { theme: "light" }).text).toContain("light");

		const before = { enabled: false, tenantId: "t1", clientId: "c1", allowedDomains: ["a.io"], signUps: "invited" };
		const after = {
			enabled: true,
			tenantId: "t2",
			clientId: "c1",
			allowedDomains: ["a.io", "b.io"],
			signUps: "everyone",
			secretChanged: true,
			unlinkedEveryone: true,
			emailOn: true,
		};
		const ms = text("set-microsoft-sign-in", before, after);
		expect(ms.text).toContain("on");
		expect(ms.details).toHaveLength(6);
		expect(ms.details.join("\n")).toContain("t1 → t2");
		expect(ms.details.join("\n")).not.toContain("c1");
		expect(ms.details.join("\n")).toContain("a.io → a.io, b.io");

		expect(text("set-microsoft-sign-in", { enabled: true }, { enabled: false }).text).toContain("off");
		expect(text("set-microsoft-sign-in", { enabled: true, allowedDomains: "x" }, { enabled: true, allowedDomains: "y" }).details).toEqual([]);
		expect(text("set-email-sign-in", null, { enabled: true }).text).toContain("on");
		expect(text("set-email-sign-in", null, { enabled: false }).text).toContain("off");
		expect(text("unlink-microsoft").details).toEqual([]);
	});

	it("diffs built-in tool config keys without reporting unchanged values", () => {
		const tool = { name: "send_email", label: "Send email" };
		expect(text("set-tool", { ...tool, enabled: false }, { ...tool, enabled: true }).text).toContain("on");
		expect(text("set-tool", { ...tool, enabled: true }, { ...tool, enabled: false }).text).toContain("off");

		const configOnly = text(
			"set-tool",
			{ ...tool, enabled: true, config: { scope: "self", signed: true } },
			{ ...tool, enabled: true, config: { scope: "team", signed: true, domains: ["a.io"] } },
		);
		expect(configOnly.text).toContain("Send email");
		expect(configOnly.details).toEqual(["scope: self → team", 'domains: — → ["a.io"]']);

		const toggledWithConfig = text("set-tool", { ...tool, enabled: true, config: { scope: "self" } }, { ...tool, enabled: false, config: { scope: "team" } });
		expect(toggledWithConfig.text).toContain("off");
		expect(toggledWithConfig.details).toEqual(["scope: self → team"]);
	});

	it("diffs app name and SMTP sender fields", () => {
		expect(text("set-app-name", { appName: "Old App" }, { appName: "Foundation AI" }).details).toEqual(["Old App → Foundation AI"]);
		expect(text("set-app-name", {}, {}).details).toEqual([]);

		const setup = text(
			"set-email-smtp",
			{ provider: null, host: null, fromEmail: null, senderName: null },
			{ provider: "outlook", host: "smtp.office365.com", fromEmail: "bot@company.org", senderName: "Acme AI", passwordChanged: true },
		);
		expect(setup.text).toContain("Outlook");
		expect(setup.details).toHaveLength(5);
		expect(setup.details.join("\n")).toContain("smtp.office365.com");
		expect(setup.details.join("\n")).toContain("bot@company.org");

		const updated = text(
			"set-email-smtp",
			{ provider: "outlook", host: "smtp.office365.com", fromEmail: "a@company.org", senderName: "Acme AI" },
			{ provider: "gmail", host: "smtp.gmail.com", fromEmail: "b@gmail.com", senderName: "Acme AI" },
		);
		expect(updated.text).toContain("Gmail");
		expect(updated.details).toHaveLength(3);
		expect(updated.details.join("\n")).not.toContain("Acme AI");

		expect(text("remove-email-smtp", { provider: "outlook", fromEmail: "bot@company.org" }).details).toEqual(["Outlook", "bot@company.org"]);
	});

	it("diffs skill and workspace updates including null/missing names", () => {
		expect(text("create-skill", null, { name: "write-memo" }).text).toContain("Write memo");
		expect(text("enable-skill", null, { name: "x" }).text).toContain("X");
		expect(text("disable-skill", null, {}).details).toEqual([]);
		expect(text("delete-skill", { name: "y" }).text).toContain("Y");

		const skillEdit = text(
			"update-skill",
			{ name: "a", description: "d", automatic: false, enabled: true },
			{ name: "b", description: "e", automatic: true, enabled: true, instructionsChanged: true },
		);
		expect(skillEdit.details).toHaveLength(4);
		expect(skillEdit.details[0]).toContain("a → b");
		expect(skillEdit.details.join("\n")).toContain("No → Yes");

		expect(text("create-workspace", null, { name: "Handbook", instructionsLength: 1200 }).details[0]).toContain("1,200");
		expect(text("create-workspace", null, {}).details).toEqual([]);
		expect(text("delete-workspace", { name: "Old" }).text).toContain("Old");

		const wsEdit = text(
			"update-workspace",
			{ name: "A", description: "x", icon: "a", instructionsLength: 10 },
			{ name: "B", description: "y", icon: "b", instructionsChanged: true, instructionsLength: 2000 },
		);
		expect(wsEdit.details).toHaveLength(4);
		expect(wsEdit.details.join("\n")).toContain("A → B");
		expect(wsEdit.details.join("\n")).toContain("10 → 2,000");
		expect(text("update-workspace", {}, { instructionsChanged: true }).details[0]).toContain("0 → 0");
	});

	it("diffs workspace sharing, member counts/roles, and team grant add/change/remove", () => {
		const opened = text("share-workspace", { orgAccess: "none" }, { orgAccess: "ask", name: "W" });
		expect(opened.text).toContain("W");
		expect(opened.details).toHaveLength(1);
		const closed = text("share-workspace", { orgAccess: "ask" }, { orgAccess: "none" });
		expect(closed.text).not.toBe(opened.text);

		expect(text("share-workspace", { members: [{ id: 1 }] }, { members: [{ id: 1 }, { id: 2 }] }).details[0]).toContain("1 → 2");
		expect(text("share-workspace", { members: [{ id: 1, access: "ask" }] }, { members: [{ id: 1, access: "edit" }] }).details).toHaveLength(1);
		expect(text("share-workspace", {}, {}).details).toEqual([]);

		// Malformed team entries are ignored; valid grants report added, role-changed, and removed teams.
		const before = { teams: [{ id: "t1", name: "HR", access: "ask" }, { id: "t2", name: "Ops", access: "ask" }, "junk", null, { id: 3 }] };
		const after = {
			teams: [
				{ id: "t1", name: "HR", access: "edit" },
				{ id: "t3", name: "Sales", access: "ask" },
			],
		};
		const teamDiff = text("share-workspace", before, after).details;
		expect(teamDiff).toHaveLength(3);
		expect(teamDiff[0]).toContain("Sales");
		expect(teamDiff[0]).toContain("can ask");
		expect(teamDiff[1]).toContain("HR");
		expect(teamDiff[1]).toContain("can ask → can edit");
		expect(teamDiff[2]).toContain("Ops");

		const fromNonArray = text("share-workspace", { teams: "none" }, { teams: [{ id: "t", name: "T", access: "edit" }] }).details;
		expect(fromNonArray).toHaveLength(1);
		expect(fromNonArray[0]).toContain("T");
		expect(fromNonArray[0]).toContain("can edit");
	});

	it("describes workspace invites, joins, and team lifecycle events", () => {
		expect(text("invite-to-workspace", null, { name: "Handbook", access: "edit" }).text).toContain("Handbook");
		expect(text("cancel-workspace-invite", { name: "Handbook" }).text).toContain("Handbook");
		expect(text("add-workspace-member", null, { name: "Handbook", access: "ask", byInvite: true }).text).toContain("by invite");
		expect(text("add-workspace-member", null, { access: "edit" }).text).toContain("can edit");

		expect(text("create-team", null, { name: "HR" }).text).toContain("HR");
		const teamEdit = text("update-team", { name: "HR", description: "a" }, { name: "People", description: "b" });
		expect(teamEdit.text).toContain("People");
		expect(teamEdit.details).toHaveLength(2);
		expect(teamEdit.details[0]).toContain("HR → People");

		expect(text("add-team-member", null, { name: "HR", role: "admin", byInvite: true }).text).toContain("by invite");
		expect(text("add-team-member", null, { name: "HR", role: "member" }).text).toContain("member");
		expect(text("set-team-role", null, { name: "HR", role: "admin" }).text).toContain("admin");
		expect(text("remove-team-member", { name: "HR" }).text).toContain("HR");
		expect(text("invite-to-team", { role: "member" }, { name: "HR", role: "admin" }).details).toHaveLength(1);
		expect(text("invite-to-team", {}, { name: "HR", role: "member" }).details).toEqual([]);
		expect(text("cancel-team-invite", { name: "HR" }).text).toContain("HR");
		expect(text("archive-team", null, { name: "HR" }).text).toContain("HR");
		expect(text("restore-team", null, { name: "HR" }).text).toContain("HR");

		const deleted = text("delete-team", { name: "HR", members: 1, grants: 2, invites: 0 });
		expect(deleted.text).toContain("HR");
		expect(deleted.details[0]).toContain("1 member");
		expect(deleted.details[0]).toContain("2 workspace grants");
		expect(deleted.details[0]).toContain("0 invites");
		expect(text("delete-team", {}).details[0]).toContain("0 members");
	});
});
