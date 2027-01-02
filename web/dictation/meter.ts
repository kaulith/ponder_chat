import { NEUTRAL_SPECTRUM, type SpectrumWeights } from "./state";

export const FLOOR_DB = -50;
export const CEIL_DB = -8;
export const HISTORY_LEN = 200;

export type MeterFrame = {
	readonly loudness: number;
	readonly spectrum: SpectrumWeights;
	readonly history: readonly number[];
	readonly tick: number;
};

/** Maps time-domain PCM samples to normalized logarithmic loudness in [0, 1] with a -50 dB noise floor. */
export function computeDbLoudness(samples: Float32Array): number {
	if (samples.length === 0) return 0;
	let sumSq = 0;
	for (let i = 0; i < samples.length; i++) {
		const s = samples[i] ?? 0;
		sumSq += s * s;
	}
	const rms = Math.sqrt(sumSq / samples.length);
	if (rms <= 1e-6) return 0;
	const db = 20 * Math.log10(rms);
	return Math.max(0, Math.min(1, (db - FLOOR_DB) / (CEIL_DB - FLOOR_DB)));
}

function bandAverage(freqData: Uint8Array, fromHz: number, toHz: number, binHz: number): number {
	const start = Math.max(1, Math.ceil(fromHz / binHz));
	const end = Math.min(freqData.length, Math.floor(toHz / binHz));
	if (end <= start) return 0;
	let sum = 0;
	for (let i = start; i < end; i++) sum += (freqData[i] ?? 0) / 255;
	return sum / (end - start);
}

/** Splits FFT magnitude bins into normalized low (<420 Hz), mid (420-2200 Hz), and high (2200-7500 Hz) color weights. */
export function computeSpectrumWeights(freqData: Uint8Array, sampleRate: number, fftSize: number): SpectrumWeights {
	if (freqData.length === 0 || sampleRate <= 0 || fftSize <= 0) return NEUTRAL_SPECTRUM;
	const binHz = sampleRate / fftSize;
	const lowRaw = bandAverage(freqData, 0, 420, binHz);
	const midRaw = bandAverage(freqData, 420, 2200, binHz);
	const highRaw = bandAverage(freqData, 2200, 7500, binHz);
	const total = lowRaw + midRaw + highRaw;
	if (total <= 1e-4) return NEUTRAL_SPECTRUM;
	return { low: lowRaw / total, mid: midRaw / total, high: highRaw / total };
}

/**
 * Attaches a live Web Audio AnalyserNode to a MediaStream and emits smoothed 60 fps
 * logarithmic dB loudness, 3-band FFT color weights, and a 72-sample scrolling waveform history.
 */
export function createAudioMeter(stream: MediaStream, onFrame: (frame: MeterFrame) => void): { stop: () => void } {
	const history = Array.from({ length: HISTORY_LEN }, () => 0.06);
	let audioCtx: AudioContext | null = null;
	let analyser: AnalyserNode | null = null;
	let timeData: Float32Array<ArrayBuffer> | null = null;
	let freqData: Uint8Array<ArrayBuffer> | null = null;

	try {
		audioCtx = new AudioContext();
		const source = audioCtx.createMediaStreamSource(stream);
		analyser = audioCtx.createAnalyser();
		analyser.fftSize = 512;
		analyser.smoothingTimeConstant = 0.65;
		source.connect(analyser);
		timeData = new Float32Array(analyser.fftSize);
		freqData = new Uint8Array(analyser.frequencyBinCount);
	} catch {
		audioCtx = null;
		analyser = null;
	}

	let rafId = 0;
	let stopped = false;
	let lastTs = 0;
	let historyAcc = 0;
	let tick = 0;
	let curLoud = 0.08;
	let curLow = NEUTRAL_SPECTRUM.low;
	let curMid = NEUTRAL_SPECTRUM.mid;
	let curHigh = NEUTRAL_SPECTRUM.high;

	const reducedMotion = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

	function step(ts: number) {
		if (stopped) return;
		const dt = lastTs > 0 ? Math.min(0.05, (ts - lastTs) / 1000) : 0.016;
		lastTs = ts;
		tick += dt;

		let targetLoud = 0.08;
		let targetSpec = NEUTRAL_SPECTRUM;
		if (analyser && timeData && freqData && audioCtx) {
			analyser.getFloatTimeDomainData(timeData);
			analyser.getByteFrequencyData(freqData);
			targetLoud = computeDbLoudness(timeData);
			targetSpec = computeSpectrumWeights(freqData, audioCtx.sampleRate, analyser.fftSize);
		}

		// Fast attack (~55ms) on speech onset, smooth release (~180ms) on silence.
		const loudRate = targetLoud > curLoud ? 18 : 6.5;
		curLoud += (targetLoud - curLoud) * Math.min(1, dt * loudRate);

		const colorRate = Math.min(1, dt * 6);
		curLow += (targetSpec.low - curLow) * colorRate;
		curMid += (targetSpec.mid - curMid) * colorRate;
		curHigh += (targetSpec.high - curHigh) * colorRate;

		historyAcc += dt;
		if (historyAcc >= 0.048) {
			historyAcc = 0;
			history.shift();
			history.push(Math.min(1, 0.06 + curLoud * 0.94));
		}

		onFrame({ loudness: curLoud, spectrum: { low: curLow, mid: curMid, high: curHigh }, history, tick });
		if (!reducedMotion) rafId = requestAnimationFrame(step);
	}

	if (reducedMotion) {
		onFrame({ loudness: 0.25, spectrum: NEUTRAL_SPECTRUM, history, tick: 0 });
	} else {
		rafId = requestAnimationFrame(step);
	}

	return {
		stop() {
			stopped = true;
			if (rafId !== 0) cancelAnimationFrame(rafId);
			if (audioCtx) {
				void audioCtx.close();
				audioCtx = null;
			}
			analyser = null;
		},
	};
}
