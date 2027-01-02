<script setup lang="ts">
import { Button } from "frappe-ui";
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, type CSSProperties } from "vue";
import { me } from "./account";
import { isModelCached, transcribeAudio, warmUp, type DownloadProgress } from "./dictation/engine";
import { createAudioMeter, HISTORY_LEN } from "./dictation/meter";
import { auraStyleFor, NEUTRAL_SPECTRUM, type DictationPhase, type SpectrumWeights } from "./dictation/state";
import { toast } from "./toasts";
import { workspaces } from "./workspaces/store";

/**
 * Full-width borderless dictation bar inside the composer footer: probes microphone access,
 * downloads the on-device TinyASR model on first use, renders a 60 fps smoothed scrolling
 * waveform, and emits voice-reactive ambient shadow styles back to ChatView.
 */
const emit = defineEmits<{
	phase: [phase: DictationPhase];
	aura: [style: CSSProperties];
	insert: [text: string];
	done: [];
}>();

const canvasRef = useTemplateRef<HTMLCanvasElement>("canvas");
const phase = ref<DictationPhase>("starting");
const seconds = ref(0);
const downloadPct = ref<number | null>(null);

const elapsed = computed(() => `${Math.floor(seconds.value / 60)}:${String(seconds.value % 60).padStart(2, "0")}`);
const statusLabel = computed(() => {
	if (phase.value === "starting") return "Starting…";
	if (phase.value === "downloading") return downloadPct.value !== null ? `Downloading · ${downloadPct.value}%` : "Downloading…";
	if (phase.value === "transcribing") return "Writing…";
	return elapsed.value;
});

let recorder: MediaRecorder | null = null;
let stream: MediaStream | null = null;
let meter: { stop: () => void } | null = null;
let secTimer: ReturnType<typeof setInterval> | null = null;
let ambientRaf = 0;
let cancelled = false;
let unmounted = false;
let latestHistory: readonly number[] = Array.from({ length: HISTORY_LEN }, () => 0.06);
const announcedPacks = new Set<string>();

function setPhase(next: DictationPhase) {
	phase.value = next;
	emit("phase", next);
	if (next === "idle") emit("aura", auraStyleFor("idle", 0, NEUTRAL_SPECTRUM, 0));
}

function stopMedia() {
	if (secTimer !== null) {
		clearInterval(secTimer);
		secTimer = null;
	}
	meter?.stop();
	meter = null;
	if (stream) {
		for (const track of stream.getTracks()) track.stop();
		stream = null;
	}
	recorder = null;
}

function stopAmbientLoop() {
	if (ambientRaf !== 0) {
		cancelAnimationFrame(ambientRaf);
		ambientRaf = 0;
	}
}

function ambientLoudness(activePhase: "starting" | "downloading" | "transcribing", tick: number): number {
	switch (activePhase) {
		case "transcribing":
			return 0.36 + 0.12 * Math.sin(tick * 4.5);
		case "downloading":
			return 0.24 + 0.06 * Math.sin(tick * 2.4);
		case "starting":
			return 0.18 + 0.05 * Math.sin(tick * 2.8);
	}
}

function startAmbientLoop(activePhase: "starting" | "downloading" | "transcribing") {
	stopAmbientLoop();
	const startTs = performance.now();
	const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
	const render = (now: number) => {
		if (unmounted || phase.value !== activePhase) return;
		const tick = (now - startTs) / 1000;
		const loudness = ambientLoudness(activePhase, tick);
		const spectrum: SpectrumWeights = {
			low: 0.33 + 0.14 * Math.sin(tick * 2.1),
			mid: 0.34 + 0.14 * Math.sin(tick * 2.1 + 2.1),
			high: 0.33 + 0.14 * Math.sin(tick * 2.1 + 4.2),
		};
		emit("aura", auraStyleFor(activePhase, loudness, spectrum, tick));
		drawWaveform(latestHistory, tick);
		if (!reduced) ambientRaf = requestAnimationFrame(render);
	};
	ambientRaf = requestAnimationFrame(render);
}

function drawWaveform(history: readonly number[], tick: number) {
	const canvas = canvasRef.value;
	if (!canvas) return;
	const rect = canvas.getBoundingClientRect();
	if (rect.width === 0 || rect.height === 0) return;
	const dpr = Math.min(window.devicePixelRatio || 1, 2);
	const w = Math.round(rect.width * dpr);
	const h = Math.round(rect.height * dpr);
	if (canvas.width !== w || canvas.height !== h) {
		canvas.width = w;
		canvas.height = h;
	}
	const ctx = canvas.getContext("2d");
	if (!ctx) return;

	ctx.save();
	ctx.scale(dpr, dpr);
	ctx.clearRect(0, 0, rect.width, rect.height);

	const dark = document.documentElement.dataset.theme === "dark" || document.documentElement.classList.contains("dark");
	const midY = rect.height / 2;
	const barW = 2;
	const pitch = 5;
	const count = Math.max(16, Math.floor((rect.width - 4) / pitch));
	const scanX = ((tick * 0.85) % 1.2) - 0.1;
	const pct = (downloadPct.value ?? 18) / 100;

	const frame = { history, count, scanX, pct, tick, dark };
	for (let i = 0; i < count; i++) {
		const u = i / Math.max(1, count - 1);
		const x = 2 + i * pitch;
		const val = sampleBarValue(frame, i, u);
		const barH = Math.max(3, val * (rect.height - 6));
		const edgeFade = Math.min(1, u * 5) * Math.min(1, (1 - u) * 18 + 0.35);
		ctx.fillStyle = barColor(frame, u, val, edgeFade);
		ctx.beginPath();
		ctx.roundRect(x, midY - barH / 2, barW, barH, 1);
		ctx.fill();
	}
	ctx.restore();
}

type DrawFrame = { history: readonly number[]; count: number; scanX: number; pct: number; tick: number; dark: boolean };

function sampleBarValue(frame: DrawFrame, i: number, u: number): number {
	if (phase.value === "starting") {
		return 0.1 + 0.08 * Math.abs(Math.sin(i * 0.28 - frame.tick * 3.2));
	}
	if (phase.value === "downloading") {
		return u <= frame.pct ? 0.22 + 0.28 * Math.abs(Math.sin(i * 0.35 + frame.tick * 2.6)) : 0.08;
	}
	const idx = frame.history.length - frame.count + i;
	return idx >= 0 ? (frame.history[idx] ?? 0.06) : 0.06;
}

function barColor(frame: DrawFrame, u: number, val: number, edgeFade: number): string {
	if (phase.value === "starting") {
		return frame.dark ? `rgba(240, 238, 232, ${0.24 * edgeFade})` : `rgba(24, 24, 27, ${0.2 * edgeFade})`;
	}
	if (phase.value === "transcribing") {
		const hit = Math.exp(-Math.pow((u - frame.scanX) * 9, 2));
		const hue = Math.round((200 + u * 110 + frame.tick * 50) % 360);
		return `hsla(${hue}, 70%, ${frame.dark ? 72 : 52}%, ${edgeFade * (0.22 + hit * 0.72)})`;
	}
	if (phase.value === "downloading") {
		if (u <= frame.pct) return frame.dark ? `rgba(236, 234, 226, ${0.78 * edgeFade})` : `rgba(23, 23, 23, ${0.76 * edgeFade})`;
		return frame.dark ? `rgba(255, 255, 255, ${0.14 * edgeFade})` : `rgba(0, 0, 0, ${0.11 * edgeFade})`;
	}
	const recency = 0.45 + 0.55 * Math.pow(u, 1.4);
	const alpha = edgeFade * recency * (0.34 + val * 0.62);
	return frame.dark ? `rgba(240, 238, 232, ${alpha})` : `rgba(24, 24, 27, ${alpha})`;
}

function contextNames() {
	const names = new Set<string>();
	const userName = me.value?.user.name.trim() ?? "";
	if (userName !== "") names.add(userName);
	for (const workspace of workspaces.value) {
		const name = workspace.name.trim();
		if (name !== "") names.add(name);
	}
	return [...names].join(", ");
}

function onDownloadProgress(progress: DownloadProgress) {
	if (phase.value === "downloading") {
		if (progress.file.endsWith(".tzf.gz") && progress.total > 0) {
			downloadPct.value = Math.min(99, Math.round((progress.loaded / progress.total) * 100));
		}
		return;
	}
	if (!progress.file.endsWith(".tzf.gz") || announcedPacks.has(progress.file)) return;
	announcedPacks.add(progress.file);
	toast.info("Downloading language pack for offline dictation. This happens once.");
}

async function acquireMicrophone(): Promise<MediaStream | null> {
	try {
		return await navigator.mediaDevices.getUserMedia({ audio: true });
	} catch {
		toast.error("The microphone could not start. Allow it for this site in your browser, then try again.");
		return null;
	}
}

function isStopped() {
	return cancelled || unmounted;
}

async function downloadModel(): Promise<boolean> {
	const probe = await acquireMicrophone();
	if (!probe) return false;
	for (const track of probe.getTracks()) track.stop();
	if (isStopped()) return false;

	downloadPct.value = null;
	setPhase("downloading");
	startAmbientLoop("downloading");
	try {
		await warmUp(onDownloadProgress);
		return !isStopped();
	} catch (error) {
		if (!isStopped()) {
			const message = error instanceof Error ? error.message : "Dictation could not load. Try again.";
			toast.error(message);
		}
		return false;
	}
}

function openRecorder(liveStream: MediaStream): MediaRecorder | null {
	try {
		return new MediaRecorder(liveStream);
	} catch {
		for (const track of liveStream.getTracks()) track.stop();
		toast.error("The microphone could not start. Allow it for this site in your browser, then try again.");
		return null;
	}
}

function beginRecording(liveStream: MediaStream, current: MediaRecorder) {
	stream = liveStream;
	recorder = current;
	const chunks: BlobPart[] = [];
	current.ondataavailable = (event) => {
		if (event.data.size > 0) chunks.push(event.data);
	};
	current.onstop = () => {
		const mimeType = current.mimeType;
		stopMedia();
		if (isStopped()) return;
		void transcribe(new Blob(chunks, { type: mimeType }));
	};

	seconds.value = 0;
	latestHistory = Array.from({ length: HISTORY_LEN }, () => 0.06);
	setPhase("recording");
	current.start();
	secTimer = setInterval(() => {
		seconds.value++;
	}, 1000);
	meter = createAudioMeter(liveStream, (frame) => {
		if (phase.value !== "recording") return;
		latestHistory = frame.history;
		emit("aura", auraStyleFor("recording", frame.loudness, frame.spectrum, frame.tick));
		drawWaveform(frame.history, frame.tick);
	});
}

async function start() {
	cancelled = false;
	setPhase("starting");
	startAmbientLoop("starting");

	const cached = await isModelCached();
	if (isStopped()) return close();

	if (cached) {
		// Pre-warm WASM from Cache API in parallel while the microphone wakes up and the person speaks.
		void warmUp().catch(() => undefined);
	} else {
		if (!(await downloadModel())) return close();
		setPhase("starting");
		startAmbientLoop("starting");
	}

	const liveStream = await acquireMicrophone();
	stopAmbientLoop();
	if (!liveStream) return close();
	if (isStopped()) {
		for (const track of liveStream.getTracks()) track.stop();
		return close();
	}

	const current = openRecorder(liveStream);
	if (!current) return close();
	beginRecording(liveStream, current);
}

async function transcribe(audio: Blob) {
	setPhase("transcribing");
	startAmbientLoop("transcribing");
	try {
		const text = (await transcribeAudio(audio, contextNames(), onDownloadProgress)).trim();
		if (unmounted || cancelled) return;
		if (text !== "") emit("insert", text);
		else toast.info("No words were heard in the recording.");
	} catch (error) {
		if (!unmounted && !cancelled) toast.error(error instanceof Error ? error.message : "The recording could not be turned into text. Try again.");
	} finally {
		stopAmbientLoop();
		if (!unmounted) close();
	}
}

function finish() {
	if (phase.value !== "recording" || !recorder) return;
	recorder.stop();
}

function cancel() {
	cancelled = true;
	if (recorder) {
		recorder.onstop = null;
		if (recorder.state !== "inactive") recorder.stop();
	}
	stopAmbientLoop();
	stopMedia();
	close();
}

function close() {
	stopAmbientLoop();
	stopMedia();
	setPhase("idle");
	emit("done");
}

defineExpose({ finish, cancel });

onMounted(() => {
	void start();
});

onBeforeUnmount(() => {
	unmounted = true;
	cancelled = true;
	if (recorder) {
		recorder.onstop = null;
		if (recorder.state !== "inactive") recorder.stop();
	}
	stopAmbientLoop();
	stopMedia();
});
</script>

<template>
	<div
		data-slot="prompt-input-speech"
		:data-state="phase"
		class="flex min-h-8 w-full min-w-0 items-center gap-2 transition-[opacity,transform] duration-150 ease-out-strong motion-reduce:transition-none"
	>
		<Button variant="ghost" size="sm" icon="lucide-x" aria-label="Cancel recording" class="touch-target shrink-0" @click="cancel" />

		<div class="relative flex min-w-0 flex-1 items-center gap-3">
			<canvas ref="canvas" class="h-7 w-full min-w-0 flex-1" aria-hidden="true" />

			<div class="flex shrink-0 items-center gap-1.5">
				<span v-if="phase === 'recording'" class="relative flex size-2 items-center justify-center" aria-hidden="true">
					<span class="absolute inline-flex size-3 rounded-full bg-surface-red-5 opacity-50 motion-safe:animate-ping" />
					<span class="relative inline-flex size-1.5 rounded-full bg-surface-red-6" />
				</span>
				<span class="whitespace-nowrap text-xs font-medium tabular-nums text-ink-gray-6">{{ statusLabel }}</span>
			</div>
		</div>

		<Button
			v-if="phase === 'recording' || phase === 'transcribing'"
			variant="solid"
			size="sm"
			:icon="phase === 'transcribing' ? 'lucide-loader-circle' : 'lucide-check'"
			:aria-label="phase === 'transcribing' ? 'Writing what you said' : 'Finish recording'"
			:disabled="phase === 'transcribing'"
			class="touch-target shrink-0"
			:class="{ 'motion-safe:[&_.lucide-loader-circle]:animate-spin': phase === 'transcribing' }"
			@click="finish"
		/>
		<span class="sr-only" role="status">{{ phase === "recording" ? "Recording" : phase === "transcribing" ? "Writing what you said" : "" }}</span>
	</div>
</template>
