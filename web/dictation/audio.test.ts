import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeToPcm16k, SAMPLE_RATE } from "./audio";

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("decodeToPcm16k", () => {
	it("returns an empty array for an empty recording", async () => {
		const pcm = await decodeToPcm16k(new Blob([]));
		expect(pcm.length).toBe(0);
	});

	it("returns channel data directly when already 16 kHz mono", async () => {
		const samples = new Float32Array([0.1, -0.2, 0.3]);
		const close = vi.fn(() => Promise.resolve());
		class FakeAudioContext {
			decodeAudioData() {
				return Promise.resolve({
					sampleRate: SAMPLE_RATE,
					numberOfChannels: 1,
					duration: samples.length / SAMPLE_RATE,
					getChannelData: () => samples,
				});
			}
			close = close;
		}
		vi.stubGlobal("AudioContext", FakeAudioContext);

		const pcm = await decodeToPcm16k(new Blob([new Uint8Array([1, 2, 3, 4])]));
		expect(Array.from(pcm)).toEqual(Array.from(samples));
		expect(close).toHaveBeenCalledTimes(1);
	});

	it("resamples non-16kHz audio via OfflineAudioContext", async () => {
		const resampled = new Float32Array([0.25, -0.5]);
		class FakeAudioContext {
			decodeAudioData() {
				return Promise.resolve({
					sampleRate: 48_000,
					numberOfChannels: 2,
					duration: 0.1,
					getChannelData: () => new Float32Array(4800),
				});
			}
			close() {
				return Promise.resolve();
			}
		}
		class FakeOfflineAudioContext {
			destination = {};
			createBufferSource() {
				return { buffer: null, connect: vi.fn(), start: vi.fn() };
			}
			startRendering() {
				return Promise.resolve({ getChannelData: () => resampled });
			}
		}
		vi.stubGlobal("AudioContext", FakeAudioContext);
		vi.stubGlobal("OfflineAudioContext", FakeOfflineAudioContext);

		const pcm = await decodeToPcm16k(new Blob([new Uint8Array([1, 2, 3, 4])]));
		expect(Array.from(pcm)).toEqual(Array.from(resampled));
	});
});
