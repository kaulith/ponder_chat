import { describe, expect, it } from "vitest";
import { buildSkillFile, checkDetails, checkSkill, MAX_BODY, MAX_DESCRIPTION, parseSkillFile, skillTitle, toSkillName } from "./skill-file.ts";

describe("shared/skill-file", () => {
	const skill = { name: "meeting-notes", description: "Turn a transcript into decisions.", automatic: true, body: "# Meeting notes\n\nWrite them." };

	it("validates skill name, description, and body limits", () => {
		expect(checkDetails(skill)).toEqual([]);
		expect(checkDetails({ name: "", description: "" })).toHaveLength(2);
		expect(checkDetails({ name: "Meeting Notes", description: "d" })).toHaveLength(1);
		expect(checkDetails({ name: `a${"-b".repeat(40)}`, description: "d" })).toHaveLength(1);
		expect(checkDetails({ name: "ok", description: "d".repeat(MAX_DESCRIPTION) })).toEqual([]);
		expect(checkDetails({ name: "ok", description: "d".repeat(MAX_DESCRIPTION + 1) })).toHaveLength(1);
		expect(checkSkill({ ...skill, body: "  " }, true)).toHaveLength(1);
		expect(checkSkill({ ...skill, body: "  " }, false)).toEqual([]);
		expect(checkSkill({ ...skill, body: "b".repeat(MAX_BODY) }, false)).toEqual([]);
		expect(checkSkill({ ...skill, body: "b".repeat(MAX_BODY + 1) }, false)).toHaveLength(1);
	});

	it("round-trips SKILL.md frontmatter including quotes, slashes, special YAML scalars, and manual invocation", () => {
		const file = buildSkillFile(skill);
		expect(parseSkillFile(file)).toEqual(skill);

		const manual = { ...skill, automatic: false, description: 'Use "quotes": and \\ slashes' };
		const written = buildSkillFile(manual);
		expect(written).toContain("disable-model-invocation: true");
		expect(parseSkillFile(written)).toEqual(manual);

		for (const description of ["- a list", "true", "12.5", "ends with:", "has # hash", ""]) {
			expect(parseSkillFile(buildSkillFile({ ...skill, description }))?.description, description).toBe(description);
		}
	});

	it("parses quoted values, folded and literal blocks, CRLF line endings, and rejects missing frontmatter", () => {
		const folded =
			"---\r\nname: notes\r\ndescription: >\r\n  Long description\r\n\r\n  over lines\r\nother: |\r\n  keep\r\n  lines\r\nquoted: 'it''s'\r\nnot a key line\r\n---\r\nBody";
		expect(parseSkillFile(folded)).toEqual({ name: "notes", description: "Long description over lines", automatic: true, body: "Body" });
		expect(parseSkillFile('---\ndescription: "a \\"b\\""\n---')).toEqual({ name: "", description: 'a "b"', automatic: true, body: "" });
		expect(parseSkillFile("no frontmatter")).toBeNull();
	});

	it("normalizes typed names into slugs and formats slugs as titles", () => {
		expect(toSkillName("Meeting  Notes_v2!")).toBe("meeting-notes-v2");
		expect(toSkillName("a -- b")).toBe("a-b");
		expect(skillTitle("meeting-notes")).toBe("Meeting notes");
		expect(skillTitle("")).toBe("");
	});
});
