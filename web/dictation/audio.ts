export const SAMPLE_RATE = 16_000;

/**
 * Decodes a browser-recorded audio Blob (WebM/Opus, Ogg/Opus, or M4A/AAC) into 16 kHz mono float32 PCM
 * in [-1, 1], which is what TinyASR expects.
 */
export async function decodeToPcm16k(audio: Blob): Promise<Float32Array<ArrayBuffer>> {
	const bytes = await audio.arrayBuffer();
	if (bytes.byteLength === 0) return new Float32Array(0);

	const context = new AudioContext();
	let decoded: AudioBuffer;
	try {
		decoded = await context.decodeAudioData(bytes.slice(0));
	} finally {
		await context.close();
	}

	if (decoded.sampleRate === SAMPLE_RATE && decoded.numberOfChannels === 1) {
		return new Float32Array(decoded.getChannelData(0));
	}

	const frameCount = Math.max(1, Math.ceil(decoded.duration * SAMPLE_RATE));
	const offline = new OfflineAudioContext(1, frameCount, SAMPLE_RATE);
	const source = offline.createBufferSource();
	source.buffer = decoded;
	source.connect(offline.destination);
	source.start(0);
	const rendered = await offline.startRendering();
	return new Float32Array(rendered.getChannelData(0));
}
