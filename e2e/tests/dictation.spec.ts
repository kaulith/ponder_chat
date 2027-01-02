import { chat, expect, test } from "../fixtures.ts";

const DICTATED = "Remind the team about the ward meeting on Friday.";

/** Dictation (web/Dictation.vue), on Chromium's fake microphone, which it allows without asking. */
test.use({ launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } });

test("serves the TinyASR WebAssembly binary from the app origin", async ({ request }) => {
	const response = await request.get("/dictation/tinyasr-v10.wasm");
	expect(response.status()).toBe(200);
	const bytes = await response.body();
	expect(bytes.subarray(0, 4).toString("latin1")).toBe("\0asm");
});

test("what a person dictates goes into the message box after typed text without charging credits", async ({ page, person, db }) => {
	await page.addInitScript((text: string) => {
		Object.assign(window, {
			__ponderDictationTranscribe: async (audio: Blob) => {
				if (audio.size === 0) throw new Error("Empty recording");
				return text;
			},
		});
	}, DICTATED);

	await page.goto("/");
	const composer = page.locator("[data-slot=prompt-input]");
	const topBefore = (await composer.boundingBox())?.y ?? 0;
	await chat.field(page).fill("Hello.");

	await page.getByRole("button", { name: /^Dictate/ }).click();
	await expect(page.locator("[data-slot=prompt-input-speech] canvas")).toBeVisible();
	await expect(page.locator("[data-slot=dictation-aura]")).toBeVisible();
	await expect(page.locator("[data-slot=conversation-empty-state]")).toHaveCSS("opacity", "0");
	const topRecording = (await composer.boundingBox())?.y ?? 0;
	expect(Math.abs(topRecording - topBefore)).toBeLessThan(2);

	await page.getByRole("button", { name: "Finish recording" }).click();
	await expect(chat.field(page)).toHaveValue(`Hello. ${DICTATED}`);
	await expect(page.locator("[data-slot=dictation-aura]")).toHaveCSS("opacity", "0");
	await expect(page.locator("[data-slot=conversation-empty-state]")).toHaveCSS("opacity", "1");

	const runs = await db`select "user", thread_id from runs where function_id = 'dictation' and "user" = ${person.id}`;
	expect(runs).toHaveLength(0);
});

test("Enter finishes recording into the box without sending, and Enter on Cancel still cancels", async ({ page, person }) => {
	void person;
	await page.addInitScript((text: string) => {
		Object.assign(window, { __ponderDictationTranscribe: async () => text });
	}, DICTATED);

	await page.goto("/");
	const field = chat.field(page);
	await field.fill("Draft.");
	await page.getByRole("button", { name: /^Dictate/ }).click();
	await expect(page.getByRole("button", { name: "Finish recording" })).toBeVisible();

	// Plain Enter from the textarea finishes dictation instead of submitting "Draft."
	await field.focus();
	await page.keyboard.press("Enter");
	await expect(field).toHaveValue(`Draft. ${DICTATED}`);
	await expect(chat.messages(page)).toHaveCount(0);

	// Enter while focused on Cancel still cancels instead of finishing.
	await page.getByRole("button", { name: /^Dictate/ }).click();
	const cancel = page.getByRole("button", { name: "Cancel recording" });
	await expect(cancel).toBeVisible();
	await cancel.focus();
	await page.keyboard.press("Enter");
	await expect(cancel).toBeHidden();
	await expect(field).toHaveValue(`Draft. ${DICTATED}`);
});

test("holding the keys records until they are let go, and a press leaves it on for Esc to cancel", async ({ page, person }) => {
	void person;
	await page.addInitScript((text: string) => {
		Object.assign(window, { __ponderDictationTranscribe: async () => text });
	}, DICTATED);

	await page.goto("/");
	const field = chat.field(page);
	const finish = page.getByRole("button", { name: "Finish recording" });
	await field.fill("Hello.");

	await page.keyboard.down("Control");
	await page.keyboard.down("Shift");
	await page.keyboard.down("Space");
	await expect(finish).toBeVisible();
	await page.waitForTimeout(500);
	await page.keyboard.up("Control");
	await page.keyboard.up("Shift");
	await page.keyboard.down("Space");
	await page.keyboard.up("Space");
	await expect(field).toHaveValue(`Hello. ${DICTATED}`);
	await expect(field).toBeFocused();

	await page.keyboard.press("Control+Shift+Space");
	await expect(finish).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(finish).toBeHidden();
	await expect(field).toHaveValue(`Hello. ${DICTATED}`);
	await expect(field).toBeFocused();
});

test("a microphone the browser refuses leaves the box as it was, and says so", async ({ page, person }) => {
	void person;
	await page.addInitScript(() => {
		navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("Permission denied", "NotAllowedError"));
	});
	await page.goto("/");
	await page.getByRole("button", { name: /^Dictate/ }).click();
	await expect(page.getByText("The microphone could not start.")).toBeVisible();
	await expect(page.getByRole("button", { name: /^Dictate/ })).toBeEnabled();
});
