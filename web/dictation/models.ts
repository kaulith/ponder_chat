/**
 * Telegram TinyASR v10 model catalog and language routing (Apache 2.0).
 * Pack mappings come directly from TelegramMessenger/TinyASR `models.json` (version 10).
 */
export const TINYASR_VERSION = 10;
export const WASM_URL = "/dictation/tinyasr-v10.wasm";
export const MODELS_BASE_URL = "https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models";
export const CACHE_NAME = "ponder-dictation-v10";
export const VAD_FILE = "silero_vad.onnx.gz";
export const LID_FILE = "tinylid.bin.gz";

/** Switch away from the fallback language only when tinylid is confident enough. */
export const AUTO_SWITCH_THRESHOLD = 0.7;

const INDIAN_LANGUAGES = ["hi", "ta", "te", "kn", "ml", "mr", "bn", "gu", "ur"] as const;

type PackEntry = { readonly languages: readonly string[]; readonly file: string };

const PACKS: readonly PackEntry[] = [
	{ languages: ["en", "ru", "uk"], file: "en-ru-uk.tzf.gz" },
	{ languages: ["es", "it", "pt"], file: "en-es-it-pt.tzf.gz" },
	{ languages: ["fr", "de"], file: "fr-de.tzf.gz" },
	{ languages: ["pl", "cs", "sk"], file: "pl-cs-sk.tzf.gz" },
	{ languages: ["nl", "sv", "no-Bokmål", "no-Nynorsk", "da", "is", "af"], file: "nl-sv-no-da-is-af.tzf.gz" },
	{ languages: ["ro", "sq"], file: "ro-sq.tzf.gz" },
	{ languages: ["hu", "fi", "et"], file: "hu-fi-et.tzf.gz" },
	{ languages: ["el"], file: "el.tzf.gz" },
	{ languages: ["bg", "sr", "sr-Latn", "hr", "bs", "sl", "mk"], file: "bg-sr-hr-bs-sl-mk.tzf.gz" },
	{ languages: ["be"], file: "be.tzf.gz" },
	{ languages: ["lt", "lv"], file: "lt-lv.tzf.gz" },
	{ languages: ["hi", "hi-Deva", "mr", "mr-Deva", "ur"], file: "hi-mr-ur.tzf.gz" },
	{ languages: ["bn"], file: "bn.tzf.gz" },
	{ languages: ["gu", "pa", "si", "or", "as"], file: "gu-bn-pa-si-or-as.tzf.gz" },
	{ languages: ["ta", "te", "kn", "ml"], file: "ta-te-kn-ml.tzf.gz" },
	{ languages: ["zh-Hans", "zh-Hant"], file: "zh.tzf.gz" },
	{ languages: ["ja", "ja-Hira", "ja-Kana"], file: "ja.tzf.gz" },
	{ languages: ["yue"], file: "yue.tzf.gz" },
	{ languages: ["ko"], file: "ko.tzf.gz" },
	{ languages: ["ar", "ar-EG", "ar-Levantine", "ar-Gulf", "ar-IQ", "ar-MA", "ar-DZ", "ar-TN", "ar-LY", "ar-SD", "ar-YE", "ar-MR"], file: "ar.tzf.gz" },
	{ languages: ["fa"], file: "fa.tzf.gz" },
	{ languages: ["am"], file: "am.tzf.gz" },
	{ languages: ["ku-Kurmanji", "ku-Sorani"], file: "ku.tzf.gz" },
	{ languages: ["he"], file: "he.tzf.gz" },
	{ languages: ["id", "ms"], file: "id-ms.tzf.gz" },
	{ languages: ["vi"], file: "vi.tzf.gz" },
	{ languages: ["th", "lo"], file: "th-lo.tzf.gz" },
	{ languages: ["my"], file: "my.tzf.gz" },
	{ languages: ["km"], file: "en-km.tzf.gz" },
	{ languages: ["tr", "az"], file: "tr-az.tzf.gz" },
	{ languages: ["uz-Latn", "uz-Latin-Russian", "uz-Cyrl"], file: "uz.tzf.gz" },
	{ languages: ["kk", "ky"], file: "kk-ky.tzf.gz" },
	{ languages: ["tg"], file: "tg.tzf.gz" },
	{ languages: ["tk"], file: "tk.tzf.gz" },
	{ languages: ["mn"], file: "mn.tzf.gz" },
	{ languages: ["tt", "ba"], file: "tt-ba.tzf.gz" },
	{ languages: ["ka", "hy"], file: "ka-hy.tzf.gz" },
];

export type ResolvedPack = { readonly code: string; readonly file: string };

const byExact = new Map<string, ResolvedPack>();
const byBase = new Map<string, ResolvedPack>();

for (const entry of PACKS) {
	for (const code of entry.languages) {
		const norm = normalizeCode(code);
		const resolved: ResolvedPack = { code, file: entry.file };
		if (!byExact.has(norm)) byExact.set(norm, resolved);
		const base = baseCode(norm);
		if (!byBase.has(base)) byBase.set(base, resolved);
	}
}

function normalizeCode(code: string) {
	return code.trim().toLowerCase().replaceAll("_", "-");
}

function baseCode(norm: string) {
	const dash = norm.indexOf("-");
	return dash === -1 ? norm : norm.slice(0, dash);
}

/** Resolves a language tag (`en`, `en-IN`, `hi-Deva`, `zh-Hans`) to its TinyASR pack and canonical code. */
export function packFor(lang: string): ResolvedPack | undefined {
	const norm = normalizeCode(lang);
	if (norm === "") return undefined;
	return byExact.get(norm) ?? byBase.get(baseCode(norm));
}

/**
 * Candidate languages for tinylid, kept narrow to reduce misdetection:
 * last confident language, supported browser locales, English, plus regional Indian languages when in India.
 */
export function candidatesFor(browserLanguages: readonly string[], lastLang?: string | null, timeZone?: string): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	const add = (tag: string | null | undefined) => {
		if (tag == null || tag === "") return;
		const resolved = packFor(tag);
		if (!resolved) return;
		const base = baseCode(normalizeCode(resolved.code));
		if (seen.has(base)) return;
		seen.add(base);
		// tinylid recognizes Kurdish variants when passed plain "ku".
		out.push(base === "ku" ? "ku" : resolved.code);
	};

	add(lastLang);
	for (const tag of browserLanguages) add(tag);
	add("en");

	const inIndia = timeZone === "Asia/Kolkata" || timeZone === "Asia/Calcutta" || browserLanguages.some((tag) => /-IN$/i.test(tag.replaceAll("_", "-")));
	if (inIndia) {
		for (const lang of INDIAN_LANGUAGES) add(lang);
	}
	return out;
}

/** Switches away from the fallback language only when tinylid is confident. */
export function chooseLanguage(detected: { lang: string; probability: number } | null, fallback: string, threshold = AUTO_SWITCH_THRESHOLD): { lang: string; confident: boolean } {
	const safeFallback = packFor(fallback)?.code ?? "en";
	if (!detected) return { lang: safeFallback, confident: false };
	const resolved = packFor(detected.lang);
	if (!resolved) return { lang: safeFallback, confident: false };
	if (detected.probability >= threshold) return { lang: resolved.code, confident: true };
	return { lang: safeFallback, confident: false };
}

/** Removes leading pause dots or stray punctuation written for initial silence. */
export function cleanTranscript(text: string) {
	return text.trim().replace(/^(?:[.,…]+(?:\s+|$))+/, "");
}
