import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { selectTests } from "./select-tests.ts";

const tempDirs: string[] = [];

afterEach(() => {
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeFixture(files: Record<string, string>): string {
	const root = mkdtempSync(join(tmpdir(), "select-tests-"));
	tempDirs.push(root);
	for (const [rel, content] of Object.entries(files)) {
		const full = join(root, rel);
		mkdirSync(dirname(full), { recursive: true });
		writeFileSync(full, content);
	}
	return root;
}

describe("scripts/select-tests", () => {
	it("triggers a full run when a global rerun-all input changes", () => {
		const root = makeFixture({});
		for (const file of ["package.json", "bun.lock", ".github/workflows/ci.yml", "shared/any.ts", "server/app.ts", "server/auth/any.ts", "e2e/fixtures.ts"]) {
			const plan = selectTests([file], root);
			expect(plan.mode, file).toBe("full");
			expect(plan.unitMode, file).toBe("full");
			expect(plan.e2eMode, file).toBe("full");
		}
	});

	it("selects transitive unit tests and matching e2e specs for a domain change", () => {
		const root = makeFixture({
			"server/schedules/rule.ts": "export const x = 1;\n",
			"server/schedules/rule.test.ts": 'import { x } from "./rule.ts";\nvoid x;\n',
			"server/schedules/tools.ts": 'import { x } from "./rule.ts";\nexport const y = x;\n',
			"server/schedules/tools.test.ts": 'import { y } from "./tools.ts";\nvoid y;\n',
			"web/unrelated.test.ts": "export {};\n",
			"e2e/tests/schedules.spec.ts": "export {};\n",
		});
		const plan = selectTests(["server/schedules/rule.ts"], root);
		expect(plan.mode).toBe("selected");
		expect(plan.unitMode).toBe("selected");
		expect(plan.unitFiles).toEqual(["server/schedules/rule.test.ts", "server/schedules/tools.test.ts"]);
		expect(plan.e2eMode).toBe("selected");
		expect(plan.e2eFiles).toEqual(["e2e/tests/schedules.spec.ts"]);
		expect(plan.runLintVue).toBe(false);
	});

	it("follows transitive imports from a helper with no same-named test file", () => {
		const root = makeFixture({
			"server/compaction/tokens.ts": "export const tokens = 1;\n",
			"server/compaction/compact.ts": 'import { tokens } from "./tokens.ts";\nexport const compact = () => tokens;\n',
			"server/compaction/compaction.test.ts": 'import { compact } from "./compact.ts";\nvoid compact;\n',
			"e2e/tests/compaction.spec.ts": "export {};\n",
		});
		const plan = selectTests(["server/compaction/tokens.ts"], root);
		expect(plan.mode).toBe("selected");
		expect(plan.unitMode).toBe("selected");
		expect(plan.unitFiles).toEqual(["server/compaction/compaction.test.ts"]);
		expect(plan.e2eFiles).toEqual(["e2e/tests/compaction.spec.ts"]);
	});

	it("falls back to full e2e for an unmapped server file instead of silently skipping", () => {
		const root = makeFixture({ "server/unmapped-feature.ts": "export const z = 1;\n" });
		const plan = selectTests(["server/unmapped-feature.ts"], root);
		expect(plan.e2eMode).toBe("full");
	});

	it("runs no ponder unit/e2e tests for docs-only changes", () => {
		const root = makeFixture({});
		const plan = selectTests(["README.md"], root);
		expect(plan.mode).toBe("selected");
		expect(plan.unitMode).toBe("none");
		expect(plan.e2eMode).toBe("none");
		expect(plan.runLintVue).toBe(false);
		expect(plan.runTypecheckVue).toBe(false);
	});
});
