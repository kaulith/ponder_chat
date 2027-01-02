import { describe, expect, it } from "vitest";
import { displayName, nameFromEmail } from "./display-name.ts";
import { nameFromFirstMessage } from "./thread-name.ts";

describe("displayName", () => {
	it("preserves a person's trimmed name when present", () => {
		expect(displayName("asha rao", "asha@example.org")).toBe("asha rao");
		expect(displayName("  Asha Rao ", "asha@example.org")).toBe("Asha Rao");
	});

	it("derives a title-cased name from the email local part when name is blank or absent", () => {
		expect(displayName("", "hussain@example.org")).toBe("Hussain");
		expect(displayName(null, "jane.doe@example.org")).toBe("Jane Doe");
		expect(displayName("   ", "dr_sita-ram+ward@example.org")).toBe("Dr Sita Ram Ward");
		expect(nameFromEmail("ABC@example.org")).toBe("ABC");
		expect(nameFromEmail("ömer@example.org")).toBe("Ömer");
	});

	it("keeps separator-only local parts and empty strings as-is", () => {
		expect(nameFromEmail("._@example.org")).toBe("._");
		expect(nameFromEmail("...@example.com")).toBe("...");
		expect(nameFromEmail("")).toBe("");
	});
});

describe("nameFromFirstMessage", () => {
	it("takes the first non-empty line and truncates long titles at word or 60-char boundaries", () => {
		expect(nameFromFirstMessage(undefined)).toBe("New chat");
		expect(nameFromFirstMessage("   \nsecond line")).toBe("New chat");
		expect(nameFromFirstMessage("Plan a trip\nwith details")).toBe("Plan a trip");
		const words = "Plan a long trip to Lisbon and Porto with stops in Sintra and the Douro valley";
		const truncated = nameFromFirstMessage(words);
		expect(truncated.endsWith("…")).toBe(true);
		expect(truncated.length).toBeLessThanOrEqual(61);
		expect(truncated).not.toContain("Douro");
		expect(nameFromFirstMessage("x".repeat(80))).toBe(`${"x".repeat(60)}…`);
	});
});
