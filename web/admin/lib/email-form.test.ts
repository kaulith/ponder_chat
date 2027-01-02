// @vitest-environment happy-dom
import { mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, nextTick, ref } from "vue";
import { SEND_EMAIL } from "../../../shared/email-tool";
import { ApiError } from "../../api";
import type { EmailData, SmtpSettings } from "../api";
import type { EmailField, EmailForm } from "./email-form";

type ConfirmArgs = { title: string; message: string; confirmLabel: string; theme?: string; onConfirm: () => Promise<void> };
type TestResponse = { to: string; via: "smtp" | "cloudflare"; provider: string | null; host: string | null };

const mocks = vi.hoisted(() => ({
	dialog: { confirm: vi.fn((_args: ConfirmArgs) => undefined) },
	toast: { success: vi.fn((_message: string) => undefined), error: vi.fn((_message: string) => undefined) },
	emailGet: vi.fn<() => Promise<EmailData>>(),
	smtpPut: vi.fn<(_input: { json: Record<string, unknown> }) => Promise<EmailData>>(),
	smtpDelete: vi.fn<() => Promise<EmailData>>(),
	testPost: vi.fn<(_input: { json: Record<string, unknown> }) => Promise<TestResponse>>(),
	toolsGet: vi.fn<() => Promise<{ tools: { name: string; enabled: boolean }[] }>>(),
	toolPut: vi.fn<(_input: { param: { name: string }; json: { enabled: boolean } }) => Promise<{ name: string; enabled: boolean }>>(),
}));

const viewerRef = ref<{ user: { email: string } } | null>({ user: { email: "admin@example.com" } });

vi.mock("frappe-ui", () => ({ dialog: mocks.dialog, toast: mocks.toast }));
vi.mock("../store", () => ({ viewer: viewerRef }));
vi.mock("../api", () => ({
	ApiError,
	unwrap: async <T>(call: Promise<T>) => call,
	admin: {
		email: {
			$get: mocks.emailGet,
			smtp: { $put: mocks.smtpPut, $delete: mocks.smtpDelete },
			test: { $post: mocks.testPost },
		},
		tools: {
			$get: mocks.toolsGet,
			":name": { $put: mocks.toolPut },
		},
	},
}));

const { PRESET_SERVERS, useEmailForm } = await import("./email-form");

const flush = async () => {
	await new Promise((resolve) => setTimeout(resolve));
	await nextTick();
};

const savedSmtp = (overrides: Partial<SmtpSettings> = {}): SmtpSettings => ({
	provider: "outlook",
	host: PRESET_SERVERS.outlook.host,
	port: PRESET_SERVERS.outlook.port,
	tls: PRESET_SERVERS.outlook.tls,
	fromEmail: "mail@example.com",
	username: "mail@example.com",
	senderName: "Acme AI",
	hasPassword: true,
	passwordUnreadable: false,
	updatedAt: "2026-12-01T00:00:00Z",
	updatedBy: "admin@example.com",
	...overrides,
});

const emailData = (overrides: Partial<EmailData> = {}): EmailData => ({
	source: "none",
	smtp: null,
	cloudflareFrom: null,
	defaultSenderName: "Acme",
	...overrides,
});

const wrappers: VueWrapper[] = [];

async function mountCurrentForm(): Promise<{ form: EmailForm; wrapper: VueWrapper }> {
	let mounted: EmailForm | undefined;
	const Host = defineComponent({
		setup() {
			mounted = useEmailForm();
			return () => null;
		},
	});
	const wrapper = mount(Host);
	wrappers.push(wrapper);
	await flush();
	if (!mounted) throw new Error("email form did not mount");
	return { form: mounted, wrapper };
}

async function mountForm(data: EmailData = emailData(), tools: { name: string; enabled: boolean }[] = [{ name: SEND_EMAIL, enabled: true }]) {
	mocks.emailGet.mockResolvedValueOnce(data);
	mocks.toolsGet.mockResolvedValueOnce({ tools });
	return mountCurrentForm();
}

function lastConfirmArgs(): ConfirmArgs {
	const call = mocks.dialog.confirm.mock.calls.at(-1);
	if (!call) throw new Error("expected confirmation dialog");
	return call[0];
}

beforeEach(() => {
	viewerRef.value = { user: { email: "admin@example.com" } };
});

afterEach(() => {
	while (wrappers.length > 0) wrappers.pop()?.unmount();
	vi.clearAllMocks();
});

describe("useEmailForm loading and hydration", () => {
	it("loads unconfigured defaults and the send_email tool switch", async () => {
		const { form } = await mountForm();
		expect(form.data).toEqual(emailData());
		expect(form.loadError).toBe("");
		expect(form.provider).toBe("outlook");
		expect(form.effectiveHost).toBe(PRESET_SERVERS.outlook.host);
		expect(form.effectivePort).toBe(PRESET_SERVERS.outlook.port);
		expect(form.effectiveTls).toBe(PRESET_SERVERS.outlook.tls);
		expect(form.testTo).toBe("admin@example.com");
		expect(form.chatEmailEnabled).toBe(true);
		expect(form.isDirty).toBe(false);
		expect(form.canSave).toBe(false);
		expect(form.testTarget).toBe("none");
		expect(form.canTest).toBe(false);
	});

	it("hydrates custom SMTP settings and keeps username blank when it matches fromEmail", async () => {
		const { form } = await mountForm(
			emailData({
				source: "smtp",
				smtp: savedSmtp({
					provider: "custom",
					host: "smtp.acme.example",
					port: 465,
					tls: "implicit",
					fromEmail: "noreply@acme.example",
					username: "smtp-user",
				}),
			}),
		);
		expect(form.provider).toBe("custom");
		expect(form.host).toBe("smtp.acme.example");
		expect(form.port).toBe("465");
		expect(form.tls).toBe("implicit");
		expect(form.username).toBe("smtp-user");
		expect(form.matchesSavedConnection).toBe(true);
		expect(form.passwordRequired).toBe(false);
		expect(form.testTarget).toBe("saved-smtp");
		expect(form.canTest).toBe(true);

		const sameUser = await mountForm(
			emailData({
				source: "smtp",
				smtp: savedSmtp({
					provider: "custom",
					host: "smtp.acme.example",
					fromEmail: "noreply@acme.example",
					username: "noreply@acme.example",
				}),
			}),
		);
		expect(sameUser.form.username).toBe("");
		expect(sameUser.form.isDirty).toBe(false);
	});

	it("requires re-entering the password when the saved password is unreadable", async () => {
		const { form } = await mountForm(emailData({ source: "smtp", smtp: savedSmtp({ passwordUnreadable: true }) }));
		expect(form.matchesSavedConnection).toBe(false);
		expect(form.passwordRequired).toBe(true);
	});

	it("isolates email settings load failures from the chat email tool switch", async () => {
		mocks.emailGet.mockRejectedValueOnce(new Error("Email backend offline"));
		mocks.toolsGet.mockResolvedValueOnce({ tools: [{ name: SEND_EMAIL, enabled: false }] });
		const { form } = await mountCurrentForm();
		expect(form.data).toBeNull();
		expect(form.loadError).toBe("Email backend offline");
		expect(form.chatEmailEnabled).toBe(false);

		const missingTool = await mountForm(emailData({ source: "cloudflare", cloudflareFrom: "cf@example.com" }), []);
		expect(missingTool.form.data?.source).toBe("cloudflare");
		expect(missingTool.form.testTarget).toBe("cloudflare");
		expect(missingTool.form.chatEmailEnabled).toBeNull();
		expect(missingTool.form.chatEmailError).not.toBe("");
	});

	it("fills testTo when viewer loads after mount without overwriting user input", async () => {
		viewerRef.value = null;
		const { form } = await mountForm();
		expect(form.testTo).toBe("");

		viewerRef.value = { user: { email: "late@example.com" } };
		await nextTick();
		expect(form.testTo).toBe("late@example.com");

		form.testTo = "custom@example.com";
		viewerRef.value = { user: { email: "other@example.com" } };
		await nextTick();
		expect(form.testTo).toBe("custom@example.com");
	});
});

describe("provider presets, security ports, dirty tracking, and discard", () => {
	it("clears entered password and errors when switching providers", async () => {
		const { form } = await mountForm();
		form.fromEmail = "bad";
		form.password = "secret-pass";
		await nextTick();
		await form.save();
		expect(form.errors.fromEmail).toBeTruthy();

		form.selectProvider("gmail");
		expect(form.provider).toBe("gmail");
		expect(form.effectiveHost).toBe(PRESET_SERVERS.gmail.host);
		expect(form.password).toBe("");
		expect(form.errors).toEqual({});

		form.password = "keep-me";
		form.selectProvider("gmail");
		expect(form.password).toBe("keep-me");
	});

	it("updates default ports on security changes while preserving custom ports", async () => {
		const { form } = await mountForm();
		form.selectProvider("custom");

		form.setSecurity("implicit");
		await nextTick();
		expect(form.port).toBe("465");
		expect(form.portNote).toContain("465");

		form.setSecurity("none");
		await nextTick();
		expect(form.port).toBe("25");
		expect(form.portNote).toContain("25");

		form.port = "2525";
		await nextTick();
		expect(form.portNote).toBe("");

		form.setSecurity("starttls");
		await nextTick();
		expect(form.port).toBe("2525");
		expect(form.portNote).toBe("");
	});

	it("warns on beforeunload only while dirty and resets state on discard", async () => {
		const { form } = await mountForm(emailData({ source: "smtp", smtp: savedSmtp() }));

		const cleanEvent = new Event("beforeunload", { cancelable: true });
		window.dispatchEvent(cleanEvent);
		expect(cleanEvent.defaultPrevented).toBe(false);

		form.senderName = "Updated Sender";
		expect(form.isDirty).toBe(true);
		const dirtyEvent = new Event("beforeunload", { cancelable: true });
		window.dispatchEvent(dirtyEvent);
		expect(dirtyEvent.defaultPrevented).toBe(true);

		form.discard();
		expect(form.isDirty).toBe(false);
		expect(form.senderName).toBe("Acme AI");
	});
});

describe("validation and saving", () => {
	it("validates custom SMTP fields, focuses the first invalid field, and clears errors on edit", async () => {
		const { form } = await mountForm();
		const focused: EmailField[] = [];
		form.setFocusHandler((field) => {
			focused.push(field);
		});

		form.selectProvider("custom");
		form.host = "bad host!";
		form.port = "70000";
		form.fromEmail = "not-an-email";
		await nextTick();
		await form.save();

		expect(mocks.smtpPut).not.toHaveBeenCalled();
		expect(form.errors.host).toBeTruthy();
		expect(form.errors.port).toBeTruthy();
		expect(form.errors.fromEmail).toBeTruthy();
		expect(form.errors.password).toBeTruthy();
		expect(focused).toEqual(["fromEmail"]);

		form.fromEmail = "mail@acme.example";
		await nextTick();
		expect(form.errors.fromEmail).toBeUndefined();
		expect(form.errors.host).toBeTruthy();

		await form.save();
		expect(focused).toEqual(["fromEmail", "host"]);
	});

	it("saves normalized custom SMTP payload and omits password when only senderName changes", async () => {
		const { form } = await mountForm();
		form.selectProvider("custom");
		form.host = "  smtp.acme.example  ";
		form.port = "587";
		form.username = "mailer";
		form.fromEmail = "noreply@acme.example";
		form.senderName = "Acme Mail";
		form.password = "pw-123";

		const customSmtp = savedSmtp({
			provider: "custom",
			host: "smtp.acme.example",
			port: 587,
			tls: "starttls",
			fromEmail: "noreply@acme.example",
			username: "mailer",
			senderName: "Acme Mail",
		});
		mocks.smtpPut.mockResolvedValueOnce(emailData({ source: "smtp", smtp: customSmtp }));
		await form.save();

		expect(mocks.smtpPut).toHaveBeenCalledWith({
			json: {
				provider: "custom",
				host: "smtp.acme.example",
				port: 587,
				tls: "starttls",
				username: "mailer",
				fromEmail: "noreply@acme.example",
				senderName: "Acme Mail",
				password: "pw-123",
			},
		});
		expect(form.password).toBe("");
		expect(form.isDirty).toBe(false);
		expect(mocks.toast.success).toHaveBeenCalledTimes(1);

		form.senderName = "Acme Support";
		mocks.smtpPut.mockResolvedValueOnce(emailData({ source: "smtp", smtp: { ...customSmtp, senderName: "Acme Support" } }));
		await form.save();

		expect(mocks.smtpPut).toHaveBeenLastCalledWith({
			json: {
				provider: "custom",
				host: "smtp.acme.example",
				port: 587,
				tls: "starttls",
				username: "mailer",
				fromEmail: "noreply@acme.example",
				senderName: "Acme Support",
			},
		});
	});

	it("preserves a fresh passing test banner across save and clears a stale one", async () => {
		const { form } = await mountForm();
		form.selectProvider("gmail");
		form.fromEmail = "ops@example.com";
		form.password = "abcd efgh ijkl mnop";

		mocks.testPost.mockResolvedValueOnce({
			to: "admin@example.com",
			via: "smtp",
			provider: "gmail",
			host: PRESET_SERVERS.gmail.host,
		});
		await form.sendTest();
		expect(form.testResult).toMatchObject({ kind: "ok", forDraft: true, stale: false });

		const gmailSmtp = savedSmtp({
			provider: "gmail",
			host: PRESET_SERVERS.gmail.host,
			fromEmail: "ops@example.com",
			username: "ops@example.com",
			senderName: "",
		});
		mocks.smtpPut.mockResolvedValueOnce(emailData({ source: "smtp", smtp: gmailSmtp }));
		await form.save();
		expect(form.testResult).toMatchObject({ kind: "ok", forDraft: false, stale: false });

		// Changing a field marks the banner stale, and saving without re-testing clears it.
		form.senderName = "Changed Name";
		expect(form.testResult?.stale).toBe(true);
		mocks.smtpPut.mockResolvedValueOnce(emailData({ source: "smtp", smtp: { ...gmailSmtp, senderName: "Changed Name" } }));
		await form.save();
		expect(form.testResult).toBeNull();
	});

	it("maps server field errors to inline inputs and generic failures to toast", async () => {
		const { form } = await mountForm();
		const focused: EmailField[] = [];
		form.setFocusHandler((field) => {
			focused.push(field);
		});

		form.fromEmail = "mail@example.com";
		form.password = "wrong";
		mocks.smtpPut.mockRejectedValueOnce(new ApiError("Bad credentials", 400, ["auth-failed"]));
		await form.save();

		expect(form.errors.password).toBe("Bad credentials");
		expect(focused).toEqual(["password"]);
		expect(mocks.toast.error).not.toHaveBeenCalled();

		mocks.smtpPut.mockRejectedValueOnce(new Error("Temporary outage"));
		await form.save();
		expect(mocks.toast.error).toHaveBeenCalledWith("Temporary outage");
	});
});

describe("removing SMTP settings", () => {
	it("confirms removal with fallback context and deletes SMTP settings", async () => {
		const { form } = await mountForm(
			emailData({
				source: "smtp",
				smtp: savedSmtp({ fromEmail: "sender@example.com" }),
				cloudflareFrom: "fallback@example.com",
			}),
		);
		form.senderName = "Unsaved";
		form.confirmRemove();

		const args = lastConfirmArgs();
		expect(args.message).toContain("sender@example.com");
		expect(args.message).toContain("fallback@example.com");

		mocks.smtpDelete.mockResolvedValueOnce(emailData({ source: "cloudflare", cloudflareFrom: "fallback@example.com" }));
		await args.onConfirm();

		expect(mocks.smtpDelete).toHaveBeenCalledTimes(1);
		expect(form.data?.source).toBe("cloudflare");
		expect(form.data?.smtp).toBeNull();
		expect(mocks.toast.success).toHaveBeenCalledTimes(1);
	});

	it("surfaces an error toast when removal fails", async () => {
		const { form } = await mountForm(emailData({ source: "smtp", smtp: savedSmtp() }));
		form.confirmRemove();
		const args = lastConfirmArgs();

		mocks.smtpDelete.mockRejectedValueOnce(new Error("Delete refused"));
		await args.onConfirm();

		expect(mocks.toast.error).toHaveBeenCalledWith("Delete refused");
		expect(form.removing).toBe(false);
	});
});

describe("sending test emails and chat email toggle", () => {
	it("validates recipient and missing sender before sending a test", async () => {
		const { form } = await mountForm();
		const focused: EmailField[] = [];
		form.setFocusHandler((field) => {
			focused.push(field);
		});

		await form.sendTest();
		expect(form.testResult).toMatchObject({ kind: "error", stale: false });
		expect(mocks.testPost).not.toHaveBeenCalled();

		form.fromEmail = "sender@example.com";
		form.password = "pw";
		form.testTo = "invalid-recipient";
		await nextTick();
		await form.sendTest();
		expect(form.errors.testTo).toBeTruthy();
		expect(focused).toEqual(["testTo"]);
		expect(mocks.testPost).not.toHaveBeenCalled();
	});

	it("sends Cloudflare test without smtp payload and maps server errors on failure", async () => {
		const { form } = await mountForm(emailData({ source: "cloudflare", cloudflareFrom: "cf@example.com" }));
		mocks.testPost.mockResolvedValueOnce({ to: "admin@example.com", via: "cloudflare", provider: null, host: null });
		await form.sendTest();

		expect(mocks.testPost).toHaveBeenCalledWith({ json: { to: "admin@example.com" } });
		expect(form.testResult).toMatchObject({ kind: "ok", via: "cloudflare", forDraft: false, stale: false });

		const focused: EmailField[] = [];
		form.setFocusHandler((field) => {
			focused.push(field);
		});
		form.fromEmail = "sender@example.com";
		form.password = "pw";
		mocks.testPost.mockRejectedValueOnce(new ApiError("Port rejected", 400, ["port"]));
		await form.sendTest();

		expect(form.errors.port).toBe("Port rejected");
		expect(focused).toEqual(["port"]);
		expect(form.testResult).toMatchObject({ kind: "error", message: "Port rejected", stale: false });
	});

	it("toggles chat email tool and rolls back on failure", async () => {
		const { form } = await mountForm();
		mocks.toolPut.mockResolvedValueOnce({ name: SEND_EMAIL, enabled: false });
		await form.setChatEmailEnabled(false);

		expect(mocks.toolPut).toHaveBeenCalledWith({ param: { name: SEND_EMAIL }, json: { enabled: false } });
		expect(form.chatEmailEnabled).toBe(false);

		mocks.toolPut.mockRejectedValueOnce(new Error("Forbidden"));
		await form.setChatEmailEnabled(true);
		expect(form.chatEmailEnabled).toBe(false);
		expect(mocks.toast.error).toHaveBeenCalledWith("Forbidden");
	});
});
