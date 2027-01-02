import { describe, expect, it } from "vitest";
import { scopeLabel, scopeRows } from "./web-scope";

describe("scopeLabel", () => {
	it("gives deep research precedence over web and workspace flags", () => {
		const research = scopeLabel({ web: false, research: true });
		expect(scopeLabel({ web: true, research: true })).toEqual(research);
		expect(scopeLabel({ web: false, research: true, inWorkspace: true })).toEqual(research);
		expect(research.label).not.toBe(scopeLabel({ web: true, research: false }).label);
	});

	it("distinguishes workspace scopes from plain chat scopes", () => {
		const plainWeb = scopeLabel({ web: true, research: false });
		const workspaceWeb = scopeLabel({ web: true, research: false, inWorkspace: true });
		const plainOff = scopeLabel({ web: false, research: false });
		const workspaceOff = scopeLabel({ web: false, research: false, inWorkspace: true });

		expect(workspaceWeb.label).not.toBe(plainWeb.label);
		expect(workspaceOff.label).not.toBe(plainOff.label);
		expect(plainWeb.label).not.toBe(plainOff.label);
		expect(workspaceWeb.label).not.toBe(workspaceOff.label);
	});
});

describe("scopeRows", () => {
	it("returns distinct descriptions and workspace-aware labels for each mode", () => {
		const plain = scopeRows(false);
		const workspace = scopeRows(true);

		expect(plain.off.label).toBe(scopeLabel({ web: false, research: false }).label);
		expect(plain.web.label).toBe(scopeLabel({ web: true, research: false }).label);
		expect(plain.research.label).toBe(scopeLabel({ web: false, research: true }).label);

		expect(workspace.off.label).toBe(scopeLabel({ web: false, research: false, inWorkspace: true }).label);
		expect(workspace.web.label).toBe(scopeLabel({ web: true, research: false, inWorkspace: true }).label);
		expect(workspace.research.label).toBe(scopeLabel({ web: false, research: true, inWorkspace: true }).label);

		expect(workspace.off.description).not.toBe(plain.off.description);
		expect(workspace.research.description).not.toBe(plain.research.description);
	});
});
