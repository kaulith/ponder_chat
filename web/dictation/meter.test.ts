import { describe, expect, it } from "vitest";
import { computeDbLoudness, computeSpectrumWeights } from "./meter";
import { auraStyleFor, NEUTRAL_SPECTRUM } from "./state";

describe("computeDbLoudness", () => {
	it("gates silence at 0 and scales louder signals logarithmically toward 1", () => {
		expect(computeDbLoudness(new Float32Array(0))).toBe(0);
		expect(computeDbLoudness(new Float32Array(64))).toBe(0);

		const quiet = new Float32Array(64).fill(0.01); // -40 dB
		const loud = new Float32Array(64).fill(0.25); // -12 dB
		const quietVal = computeDbLoudness(quiet);
		const loudVal = computeDbLoudness(loud);
		expect(quietVal).toBeGreaterThan(0.15);
		expect(quietVal).toBeLessThan(0.35);
		expect(loudVal).toBeGreaterThan(0.8);
		expect(loudVal).toBeLessThanOrEqual(1);
	});
});

describe("computeSpectrumWeights", () => {
	it("returns neutral weights on silence and shifts toward dominant frequency bands", () => {
		expect(computeSpectrumWeights(new Uint8Array(256), 48_000, 512)).toEqual(NEUTRAL_SPECTRUM);

		const bassHeavy = new Uint8Array(256);
		bassHeavy[2] = 240; // ~187 Hz
		const bass = computeSpectrumWeights(bassHeavy, 48_000, 512);
		expect(bass.low).toBeGreaterThan(0.9);
		expect(bass.mid).toBe(0);

		const trebleHeavy = new Uint8Array(256);
		trebleHeavy[40] = 240; // ~3750 Hz
		const treble = computeSpectrumWeights(trebleHeavy, 48_000, 512);
		expect(treble.high).toBeGreaterThan(0.9);
	});
});

describe("auraStyleFor", () => {
	it("hides the aura when idle and blooms scale, blur, and opacity with loudness when active", () => {
		expect(auraStyleFor("idle", 0.8, NEUTRAL_SPECTRUM, 1)).toMatchObject({ opacity: 0 });
		const quiet = auraStyleFor("recording", 0, { low: 0.7, mid: 0.2, high: 0.1 }, 0);
		const loud = auraStyleFor("recording", 1, { low: 0.1, mid: 0.2, high: 0.7 }, 1);
		expect(Number(loud.opacity)).toBeGreaterThan(Number(quiet.opacity));
		expect(quiet.filter).toBe("blur(14px)");
		expect(loud.filter).toBe("blur(29px)");
		expect(String(loud.background)).toContain("radial-gradient");
	});
});
