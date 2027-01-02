import { onBeforeUnmount } from "vue";

/** A press at least this long is a hold: letting go ends the recording. A shorter one leaves it on, until the next press. */
const HOLD_MS = 400;

/** The keys, as the microphone's tooltip shows them. */
export const dictationKeysLabel = () => (/mac/i.test(navigator.userAgent) ? "⌃⇧Space" : "Ctrl+Shift+Space");

function isDictationChord(event: KeyboardEvent) {
	return event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey && !event.repeat && !event.defaultPrevented;
}

function isPlainEnter(event: KeyboardEvent) {
	return event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing && !event.repeat && !event.defaultPrevented;
}

function isInteractiveTarget(target: EventTarget | null, container: HTMLElement | null | undefined) {
	if (!(target instanceof HTMLElement)) return false;
	if (target.closest('button, a, [role="button"], [role="menuitem"], [role="option"]')) return true;
	const isEditable = target.matches("input, textarea, select") || target.isContentEditable;
	return isEditable && container?.contains(target) !== true;
}

/**
 * Hold Ctrl+Shift+Space to talk, on every system: macOS sends no keyup for a key let go while
 * Cmd is down. The focus stays where it is, so the words can be edited and sent at once.
 * Plain Enter finishes an active recording (and is swallowed while transcribing so an impatient
 * press never sends the box before the transcript lands). Esc cancels.
 */
export function useDictationKeys(options: {
	element: () => HTMLElement | null | undefined;
	recording: () => boolean;
	busy?: () => boolean;
	press: () => void;
	cancel: () => void;
}) {
	let pressedAt: number | undefined;
	let spaceDown = false;

	function shouldCancel(event: KeyboardEvent) {
		return event.key === "Escape" && (options.recording() || options.busy?.() === true) && reachable();
	}

	function shouldHandleEnter(event: KeyboardEvent) {
		return isPlainEnter(event) && reachable() && !isInteractiveTarget(event.target, options.element());
	}

	function onKeydown(event: KeyboardEvent) {
		if (shouldCancel(event)) {
			// As in the recorder: Esc may also stop the reply.
			event.preventDefault();
			event.stopPropagation();
			options.cancel();
			return;
		}
		if (options.recording() && shouldHandleEnter(event)) {
			event.preventDefault();
			event.stopPropagation();
			options.press();
			return;
		}
		if (options.busy?.() === true && shouldHandleEnter(event)) {
			event.preventDefault();
			event.stopPropagation();
			return;
		}
		if (event.code !== "Space") return;
		// The key repeats while held, also after Ctrl or Shift is let go, and would type spaces.
		if (spaceDown) return event.preventDefault();
		if (!isDictationChord(event) || !reachable()) return;
		event.preventDefault();
		spaceDown = true;
		pressedAt = options.recording() ? undefined : performance.now();
		options.press();
	}

	function onKeyup(event: KeyboardEvent) {
		if (event.code === "Space") spaceDown = false;
		if (["Space", "ControlLeft", "ControlRight", "ShiftLeft", "ShiftRight"].includes(event.code)) letGo();
	}

	function letGo() {
		if (pressedAt === undefined) return;
		const held = performance.now() - pressedAt >= HOLD_MS;
		pressedAt = undefined;
		if (held && options.recording()) options.press();
	}

	/** Not while the message box is hidden, or behind a dialog. */
	function reachable() {
		const element = options.element();
		if (element == null || !element.checkVisibility()) return false;
		const dialog = document.activeElement?.closest('[role="dialog"]');
		return dialog == null || dialog.contains(element);
	}

	/** Another window has the keys now, so their keyup never comes. */
	function onBlur() {
		spaceDown = false;
		letGo();
	}

	addEventListener("keydown", onKeydown, { capture: true });
	addEventListener("keyup", onKeyup, { capture: true });
	addEventListener("blur", onBlur);
	onBeforeUnmount(() => {
		removeEventListener("keydown", onKeydown, { capture: true });
		removeEventListener("keyup", onKeyup, { capture: true });
		removeEventListener("blur", onBlur);
	});
}
