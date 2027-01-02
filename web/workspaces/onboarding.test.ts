import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_APP_NAME, setAppName } from "../brand";
import { setupStep, type SetupStepKey } from "./onboarding";

afterEach(() => {
	setAppName(DEFAULT_APP_NAME);
});

describe("workspace empty-section setup steps", () => {
	it("uses the configured white-label app name in setup descriptions and never hardcodes Ponder", () => {
		setAppName("BWH AI");
		const keys: SetupStepKey[] = ["instructions", "documents", "connectors", "dashboards"];
		const steps = keys.map((key) => setupStep(key));
		for (const step of steps) {
			expect(step.title.length).toBeGreaterThan(0);
			expect(step.action.length).toBeGreaterThan(0);
			expect(step.description).not.toContain("Ponder");
		}
		for (const key of ["instructions", "documents", "connectors"] as const) {
			expect(setupStep(key).description).toContain("BWH AI");
		}
	});
});
