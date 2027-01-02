import { describe, expect, it } from "vitest";
import { candidatesFor, chooseLanguage, cleanTranscript, packFor } from "./models";

describe("packFor", () => {
	it("resolves exact variants, case-insensitive tags, and base locales", () => {
		expect(packFor("en")).toEqual({ code: "en", file: "en-ru-uk.tzf.gz" });
		expect(packFor("en-IN")).toEqual({ code: "en", file: "en-ru-uk.tzf.gz" });
		expect(packFor("hi_Deva")).toEqual({ code: "hi-Deva", file: "hi-mr-ur.tzf.gz" });
		expect(packFor("ta")).toEqual({ code: "ta", file: "ta-te-kn-ml.tzf.gz" });
		expect(packFor("zh-Hant")).toEqual({ code: "zh-Hant", file: "zh.tzf.gz" });
		expect(packFor("")).toBeUndefined();
		expect(packFor("xx")).toBeUndefined();
	});
});

describe("candidatesFor", () => {
	it("adds Indian languages when locale or timezone is in India, deduplicating by base language", () => {
		expect(candidatesFor(["en-US"], null, "America/New_York")).toEqual(["en"]);
		expect(candidatesFor(["en-IN", "en-US"], "hi", "Asia/Kolkata")).toEqual(["hi", "en", "ta", "te", "kn", "ml", "mr", "bn", "gu", "ur"]);
		expect(candidatesFor(["ku-Sorani"], null, "UTC")).toEqual(["ku", "en"]);
	});
});

describe("chooseLanguage", () => {
	it("keeps the fallback language when tinylid confidence is below threshold", () => {
		expect(chooseLanguage({ lang: "hi", probability: 0.42 }, "en")).toEqual({ lang: "en", confident: false });
		expect(chooseLanguage({ lang: "hi", probability: 0.97 }, "en")).toEqual({ lang: "hi", confident: true });
		expect(chooseLanguage({ lang: "ta", probability: 0.99 }, "en")).toEqual({ lang: "ta", confident: true });
		expect(chooseLanguage(null, "hi")).toEqual({ lang: "hi", confident: false });
		expect(chooseLanguage({ lang: "xx", probability: 0.99 }, "unknown")).toEqual({ lang: "en", confident: false });
	});
});

describe("cleanTranscript", () => {
	it("strips leading pause dots while keeping words starting with a dot", () => {
		expect(cleanTranscript(" .  how is the weather.")).toBe("how is the weather.");
		expect(cleanTranscript(" ...")).toBe("");
		expect(cleanTranscript(".NET is a framework.")).toBe(".NET is a framework.");
	});
});
