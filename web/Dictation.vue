<script setup lang="ts">
import { PromptInputButton } from "frappe-ui-ai-elements";
import { dictationKeysLabel, useDictationKeys } from "./dictation-keys";

/**
 * Dictation trigger in the message box: the microphone button + Ctrl+Shift+Space / Esc shortcuts.
 * The recorder and on-device speech worker load lazily in ChatView (DictationBar.vue) only on
 * first activation so the initial page stays light.
 */
const props = defineProps<{
	disabled?: boolean;
	active?: boolean;
	recording?: boolean;
	busy?: boolean;
	container?: HTMLElement | null;
}>();

const emit = defineEmits<{
	start: [];
	finish: [];
	cancel: [];
}>();

const supported = typeof MediaRecorder !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia) && typeof WebAssembly !== "undefined";
const label = matchMedia("(pointer: fine)").matches ? `Dictate (hold ${dictationKeysLabel()})` : "Dictate";

if (supported)
	useDictationKeys({
		element: () => props.container,
		recording: () => Boolean(props.recording),
		busy: () => Boolean(props.busy),
		press() {
			if (props.recording) emit("finish");
			else if (!props.disabled && !props.active) emit("start");
		},
		cancel: () => emit("cancel"),
	});
</script>

<template>
	<PromptInputButton v-if="supported" :label="label" icon="lucide-mic" :disabled="disabled" @click="emit('start')" />
</template>
