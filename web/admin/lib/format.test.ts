import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clockTime } from "../../dates";

vi.mock("frappe-ui", async () => {
	const { default: dayjs } = await import("dayjs");
	const { default: utc } = await import("dayjs/plugin/utc");
	dayjs.extend(utc);
	return { dayjs };
});

const { creditValue, date, dollars, lastActive, resetTime } = await import("./format");
const { settings } = await import("../store");

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date("2026-11-20T12:00:00.000Z"));
});
afterEach(() => {
	vi.useRealTimers();
	settings.creditsPerUsd = 1000;
});

describe("format", () => {
	it("turns credits into dollars at the saved credit value", () => {
		expect(dollars(500)).toBe("$0.50");
		settings.creditsPerUsd = 100;
		expect(dollars(500)).toBe("$5.00");
	});

	it("writes what one credit is worth, or a dash for none", () => {
		expect(creditValue(1000)).toBe("$0.001");
		expect(creditValue(0)).toBe("—");
		expect(creditValue(-5)).toBe("—");
	});

	it("says Never or when for the last activity", () => {
		expect(lastActive(null)).toBe("Never");
		expect(lastActive("2026-11-20T09:00:00.000Z")).toBe("3 hours ago");
	});

	it("writes a full date, or a dash", () => {
		expect(date(null)).toBe("—");
		expect(date("2026-11-05")).toBe("5 Nov 2026");
	});

	it("gives next midnight UTC in the viewer's clock", () => {
		expect(resetTime()).toBe(clockTime("2026-11-21T00:00:00.000Z"));
	});
});
