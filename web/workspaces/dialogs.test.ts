// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, nextTick } from "vue";
import { brandName, DEFAULT_APP_NAME, setAppName } from "../brand";
import {
	closeWorkspaceDialog,
	dialogTitle,
	generalAccessNote,
	INSTRUCTIONS_PLACEHOLDER,
	openWorkspaceDialog,
	useFrameFocus,
	workspaceDialog,
	workspaceDialogUsed,
} from "./dialogs";
import type { WorkspaceDetail } from "./store";

function makeWorkspace(name = "HR Policies"): WorkspaceDetail {
	return { id: "w1", slug: "hr-policies", name } as unknown as WorkspaceDetail;
}

beforeEach(() => {
	workspaceDialog.open = false;
	workspaceDialog.serial = 0;
	workspaceDialog.request = null;
	workspaceDialogUsed.value = false;
});

afterEach(() => {
	vi.unstubAllGlobals();
	document.body.innerHTML = "";
	setAppName(DEFAULT_APP_NAME);
});

describe("web/workspaces/dialogs", () => {
	it("opens and closes workspace dialogs while incrementing serial and keeping request", () => {
		const req = { kind: "new" as const, onMade: vi.fn() };
		openWorkspaceDialog(req);
		expect(workspaceDialog.open).toBe(true);
		expect(workspaceDialog.serial).toBe(1);
		expect(workspaceDialog.request).toStrictEqual(req);
		expect(workspaceDialogUsed.value).toBe(true);

		closeWorkspaceDialog();
		expect(workspaceDialog.open).toBe(false);
		expect(workspaceDialog.request).toStrictEqual(req);
	});

	it("updates the instructions placeholder with the configured white-label brand name", () => {
		expect(INSTRUCTIONS_PLACEHOLDER.value).toContain(brandName.value);
		setAppName("BWH AI");
		expect(INSTRUCTIONS_PLACEHOLDER.value).toContain("BWH AI");
		expect(INSTRUCTIONS_PLACEHOLDER.value).not.toContain("Ponder");
	});

	it("derives distinct dialog titles and general access notes per mode and role", () => {
		const titles = [
			dialogTitle({ kind: "new", onMade: () => undefined }),
			dialogTitle({ kind: "instructions", workspace: makeWorkspace(), onSaved: () => undefined }),
			dialogTitle({ kind: "connector", workspaceId: "w1", onSaved: () => undefined, onAuthenticateNow: () => undefined }),
			dialogTitle({ kind: "share", workspace: makeWorkspace("Finance"), onSaved: () => undefined, onGone: () => undefined }),
		];
		expect(new Set(titles).size).toBe(titles.length);
		expect(titles[3]).toContain("Finance");

		const notes = [generalAccessNote("none", false), generalAccessNote("ask", false), generalAccessNote("none", true), generalAccessNote("ask", true)];
		expect(new Set(notes).size).toBe(notes.length);
	});

	it("useFrameFocus moves focus from an active close button to the dialog frame", async () => {
		vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
			cb(0);
			return 1;
		});

		const dialogEl = document.createElement("div");
		dialogEl.setAttribute("role", "dialog");
		dialogEl.tabIndex = -1;
		const closeBtn = document.createElement("button");
		dialogEl.appendChild(closeBtn);
		document.body.appendChild(dialogEl);

		const focusSpy = vi.spyOn(dialogEl, "focus");
		closeBtn.focus();

		const Comp = defineComponent({
			setup() {
				useFrameFocus();
				return () => h("div");
			},
		});
		const wrapper = mount(Comp);
		await nextTick();
		expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
		wrapper.unmount();
	});
});
