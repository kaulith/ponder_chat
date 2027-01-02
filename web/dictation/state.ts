import type { CSSProperties } from "vue";

export type DictationPhase = "idle" | "starting" | "downloading" | "recording" | "transcribing";

export type SpectrumWeights = {
	readonly low: number;
	readonly mid: number;
	readonly high: number;
};

export const NEUTRAL_SPECTRUM: SpectrumWeights = { low: 0.34, mid: 0.36, high: 0.3 };

/**
 * Computes the diffused ambient shadow style behind the composer card.
 * Logarithmic dB loudness drives shrink/bloom (scale, blur, opacity);
 * 3 FFT frequency bands (low/mid/high) weight the warm, violet, and teal light pools.
 */
export function auraStyleFor(phase: DictationPhase, loudness: number, spectrum: SpectrumWeights, tick: number): CSSProperties {
	if (phase === "idle") {
		return { opacity: 0, transform: "scale(0.92)", filter: "blur(14px)" };
	}

	const loud = Math.max(0, Math.min(1, loudness));
	const scaleX = (0.945 + loud * 0.095).toFixed(4);
	const scaleY = (0.9 + loud * 0.2).toFixed(4);
	const blurPx = Math.round(14 + loud * 15);
	const opacity = (0.16 + loud * 0.72).toFixed(3);

	const lowX = Math.round(22 + Math.sin(tick * 0.9) * 10);
	const midX = Math.round(50 + Math.cos(tick * 0.75) * 12);
	const highX = Math.round(78 + Math.sin(tick * 1.1 + 1.4) * 10);

	const lowAlpha = Math.min(0.95, 0.25 + spectrum.low * 1.55);
	const midAlpha = Math.min(0.95, 0.25 + spectrum.mid * 1.55);
	const highAlpha = Math.min(0.95, 0.25 + spectrum.high * 1.55);

	return {
		opacity,
		transform: `scale(${scaleX}, ${scaleY})`,
		filter: `blur(${blurPx}px)`,
		background: [
			`radial-gradient(48% 120% at ${lowX}% 55%, rgba(251, 146, 60, ${lowAlpha.toFixed(2)}) 0%, rgba(244, 114, 182, ${(lowAlpha * 0.75).toFixed(2)}) 45%, transparent 78%)`,
			`radial-gradient(52% 125% at ${midX}% 45%, rgba(139, 92, 246, ${midAlpha.toFixed(2)}) 0%, rgba(96, 165, 250, ${(midAlpha * 0.75).toFixed(2)}) 48%, transparent 80%)`,
			`radial-gradient(48% 120% at ${highX}% 55%, rgba(45, 212, 191, ${highAlpha.toFixed(2)}) 0%, rgba(56, 189, 248, ${(highAlpha * 0.75).toFixed(2)}) 45%, transparent 78%)`,
		].join(", "),
	};
}
