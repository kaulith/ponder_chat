import { describe, expect, it } from "vitest";
import { systemLines } from "./system-spend";

describe("systemLines", () => {
	it("returns known lines with null metrics while spend is loading", () => {
		const lines = systemLines(undefined);
		expect(lines.length).toBeGreaterThan(0);
		expect(lines.every((line) => line.usd === null && line.calls === null)).toBe(true);
	});

	it("fills matching known lines and defaults absent functions to zero", () => {
		const knownIds = systemLines(undefined).map((line) => line.functionId);
		const targetId = knownIds[Math.min(2, knownIds.length - 1)];
		const lines = systemLines({ usd: 1.5, calls: 12, byFunction: [{ functionId: targetId, usd: 0.5, calls: 10 }] });
		expect(lines).toHaveLength(knownIds.length);
		const matched = lines.find((line) => line.functionId === targetId);
		expect(matched).toMatchObject({ functionId: targetId, usd: 0.5, calls: 10 });
		const absent = lines.filter((line) => line.functionId !== targetId);
		expect(absent.every((line) => line.usd === 0 && line.calls === 0)).toBe(true);
	});

	it("appends unknown functions at the end labeled by their functionId", () => {
		const baseCount = systemLines(undefined).length;
		const lines = systemLines({ usd: 2, calls: 3, byFunction: [{ functionId: "new-thing", usd: 2, calls: 3 }] });
		expect(lines).toHaveLength(baseCount + 1);
		expect(lines.at(-1)).toEqual({ functionId: "new-thing", label: "new-thing", what: "", usd: 2, calls: 3 });
	});
});
