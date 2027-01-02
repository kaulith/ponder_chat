// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, defineComponent, h, nextTick } from "vue";
import type { Credits, Me } from "./account";

type ConfirmArgs = { title: string; onConfirm: () => Promise<void> };

const mocks = vi.hoisted(() => ({
	toast: { success: vi.fn((_message: string) => undefined) },
	confirm: vi.fn((_args: ConfirmArgs) => undefined),
	refreshCredits: vi.fn(() => Promise.resolve()),
	post: vi.fn(() => Promise.resolve({})),
	unwrap: vi.fn((call: Promise<unknown>, _failure?: string) => call),
	me: { value: undefined as unknown },
}));
vi.mock("./toasts", () => ({ toast: mocks.toast }));
vi.mock("./dialogs", () => ({ dialog: { confirm: mocks.confirm } }));
vi.mock("./account", async () => {
	const { ref } = await import("vue");
	const me = ref<unknown>(undefined);
	mocks.me = me;
	return { me, refreshCredits: mocks.refreshCredits };
});
vi.mock("./api", async (importOriginal) => {
	const { ApiError } = await importOriginal<typeof import("./api")>();
	return { ApiError, unwrap: mocks.unwrap, client: { api: { credits: { request: { $post: mocks.post } } } } };
});

const { askForMoreCredits, outOfCreditsNotice, useCreditRequestWatch } = await import("./credit-request");
const { ApiError } = await import("./api");

const credits = (request: Record<string, unknown> | null) => ({ used: 10, limit: 10, request }) as unknown as Credits;
const meWith = (request: Record<string, unknown> | null) => ({ user: { id: "u" }, credits: credits(request) }) as unknown as Me;

afterEach(() => vi.clearAllMocks());

describe("outOfCreditsNotice", () => {
	it("disables new requests while one is pending and includes the refill time", () => {
		const notice = outOfCreditsNotice(credits({ status: "pending" }), "5:30 AM");
		expect(notice.canAsk).toBe(false);
		expect(notice.title).toBeTruthy();
		expect(notice.description).toContain("5:30 AM");
	});

	it("allows asking again after a declined request and includes the refill time", () => {
		const pending = outOfCreditsNotice(credits({ status: "pending" }), "5:30 AM");
		const declined = outOfCreditsNotice(credits({ status: "declined" }), "5:30 AM");
		expect(declined.canAsk).toBe(true);
		expect(declined.description).toContain("5:30 AM");
		expect(declined.description).not.toBe(pending.description);
	});

	it("allows asking when there is no active request and includes the refill time", () => {
		const notice = outOfCreditsNotice(undefined, "6:00 AM");
		expect(notice.canAsk).toBe(true);
		expect(notice.title).toBeTruthy();
		expect(notice.description).toContain("6:00 AM");
		expect(outOfCreditsNotice(credits(null), "6:00 AM").canAsk).toBe(true);
	});

	it("disables requests when the organisation's daily limit is reached", () => {
		const personal = outOfCreditsNotice(credits(null), "6:00 AM");
		const org = outOfCreditsNotice({ ...credits(null), orgLimitReached: true }, "6:00 AM");
		expect(org.canAsk).toBe(false);
		expect(org.title).not.toBe(personal.title);
		expect(org.description).toContain("6:00 AM");
	});
});

describe("askForMoreCredits", () => {
	function confirmed() {
		askForMoreCredits();
		const args = mocks.confirm.mock.calls[0]?.[0];
		if (!args) throw new Error("No dialog");
		expect(args.title).toBe("Request more credits");
		return args.onConfirm();
	}

	it("sends the request, then refreshes the credits", async () => {
		await confirmed();
		expect(mocks.post).toHaveBeenCalled();
		expect(mocks.unwrap).toHaveBeenCalledWith(expect.any(Promise), "The request could not be sent. Try again.");
		expect(mocks.refreshCredits).toHaveBeenCalled();
	});

	it("treats a request already waiting as sent", async () => {
		mocks.unwrap.mockRejectedValueOnce(new ApiError("Already", 409));
		await confirmed();
		expect(mocks.refreshCredits).toHaveBeenCalled();
	});

	it("throws any other failure, for the dialog to show", async () => {
		mocks.unwrap.mockRejectedValueOnce(new ApiError("Nope", 500));
		await expect(confirmed()).rejects.toThrow("Nope");
		expect(mocks.refreshCredits).not.toHaveBeenCalled();
	});
});

describe("useCreditRequestWatch", () => {
	const listeners = new Map<string, () => void>();

	beforeEach(() => {
		vi.useFakeTimers();
		listeners.clear();
		vi.stubGlobal(
			"addEventListener",
			vi.fn((type: string, listener: () => void) => void listeners.set(type, listener)),
		);
		vi.stubGlobal(
			"removeEventListener",
			vi.fn((type: string, listener: () => void) => {
				if (listeners.get(type) === listener) listeners.delete(type);
			}),
		);
		mocks.me.value = meWith(null);
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	function mount() {
		const Watcher = defineComponent({
			setup() {
				useCreditRequestWatch();
				return () => null;
			},
		});
		const app = createApp({ render: () => h(Watcher) });
		app.mount(document.createElement("div"));
		return { unmount: () => app.unmount() };
	}

	it("asks every 30 seconds and on focus while a request waits, and stops when answered", async () => {
		const { unmount } = mount();
		expect(listeners.has("focus")).toBe(false);

		mocks.me.value = meWith({ status: "pending" });
		await nextTick();
		expect(listeners.has("focus")).toBe(true);
		vi.advanceTimersByTime(30_000);
		expect(mocks.refreshCredits).toHaveBeenCalledTimes(1);
		listeners.get("focus")?.();
		expect(mocks.refreshCredits).toHaveBeenCalledTimes(2);

		mocks.me.value = meWith({ status: "approved", credits: 25 });
		await nextTick();
		expect(mocks.toast.success).toHaveBeenCalledWith("You got 25 more credits for today");
		expect(listeners.has("focus")).toBe(false);
		vi.advanceTimersByTime(60_000);
		expect(mocks.refreshCredits).toHaveBeenCalledTimes(2);
		unmount();
	});

	it("says nothing for a decline, and stops when unmounted", async () => {
		mocks.me.value = meWith({ status: "pending" });
		const { unmount } = mount();
		expect(listeners.has("focus")).toBe(true);
		mocks.me.value = meWith({ status: "declined" });
		await nextTick();
		expect(mocks.toast.success).not.toHaveBeenCalled();
		mocks.me.value = meWith({ status: "pending" });
		await nextTick();
		unmount();
		expect(listeners.has("focus")).toBe(false);
	});

	it("pauses polling while hidden and catches up on visibilitychange", async () => {
		let hidden = true;
		Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
		try {
			mocks.me.value = meWith({ status: "pending" });
			const { unmount } = mount();
			vi.advanceTimersByTime(60_000);
			expect(mocks.refreshCredits).not.toHaveBeenCalled();

			hidden = false;
			document.dispatchEvent(new Event("visibilitychange"));
			expect(mocks.refreshCredits).toHaveBeenCalledTimes(1);
			unmount();
		} finally {
			Reflect.deleteProperty(document, "hidden");
		}
	});
});
