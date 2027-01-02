import { chat, expect, test } from "../fixtures.ts";

test("the sidebar collapses, survives a reload, and reopens from the header or shortcut", async ({ page, person }) => {
	void person;
	await page.goto("/");
	const slot = page.locator('[data-slot="sidebar-slot"]');
	const expand = page.locator('[data-slot="sidebar-expand"]');
	const width = async () => (await slot.boundingBox())?.width ?? 0;

	await expect(slot).toHaveAttribute("data-state", "expanded");
	await expect.poll(width).toBeGreaterThan(0);
	await expect(page.getByRole("button", { name: "New chat" })).toHaveCount(1);
	await page.locator('[data-slot="sidebar-collapse"]').click();
	await expect(slot).toHaveAttribute("data-state", "collapsed");
	await expect.poll(width).toBe(0);
	await expect(expand).toBeVisible();
	await expect(page.getByRole("button", { name: "New chat" })).toHaveCount(1);

	await page.reload();
	await expect(slot).toHaveAttribute("data-state", "collapsed");
	await expect.poll(width).toBe(0);
	await expect(expand).toBeVisible();

	await expand.click();
	await expect(slot).toHaveAttribute("data-state", "expanded");
	await expect.poll(width).toBeGreaterThan(0);

	const modifier = process.platform === "darwin" ? "Meta" : "Control";
	await page.keyboard.press(`${modifier}+KeyB`);
	await expect(slot).toHaveAttribute("data-state", "collapsed");
	await expect.poll(width).toBe(0);
	await page.keyboard.press(`${modifier}+KeyB`);
	await expect(slot).toHaveAttribute("data-state", "expanded");
	await expect.poll(width).toBeGreaterThan(0);
});

test("collapsed header controls stay clear of the chat title on narrow desktops", async ({ page, person }) => {
	void person;
	await page.setViewportSize({ width: 768, height: 800 });
	await page.goto("/");
	await chat.send(page, "Narrow desktop title");
	await chat.idle(page);
	const slot = page.locator('[data-slot="sidebar-slot"]');
	await page.locator('[data-slot="sidebar-collapse"]').click();
	await expect(slot).toHaveAttribute("data-state", "collapsed");
	await expect.poll(async () => (await slot.boundingBox())?.width ?? -1).toBe(0);

	const controlsBox = await page.locator('[data-slot="sidebar-header-controls"]').boundingBox();
	const headingBox = await page.locator('[data-slot="chat-header"]').getByRole("heading", { level: 1 }).boundingBox();
	expect(controlsBox).not.toBeNull();
	expect(headingBox).not.toBeNull();
	expect(controlsBox!.x + controlsBox!.width).toBeLessThanOrEqual(headingBox!.x + 1);
});
