import { describe, expect, it } from "vitest";
import { cadenceText, clockText, describeRule, isTimeZone, ordinal, scheduleState, zonedRunText, zoneName, type ScheduleView } from "./schedules.ts";

describe("shared/schedules", () => {
	const view = (fields: Partial<ScheduleView>) => ({
		enabled: true,
		rule: { freq: "daily" as const, hour: 9, minute: 0 },
		timezone: "Asia/Kolkata",
		lastRunAt: null,
		lastRunStatus: null,
		...fields,
	});

	it("classifies a schedule as needs-approval, active, done, or paused", () => {
		expect(scheduleState(view({ lastRunStatus: "needs_approval" }))).toBe("needs-approval");
		expect(scheduleState(view({}))).toBe("active");
		expect(scheduleState(view({ enabled: false, rule: { freq: "once", runAt: "2026-12-08T19:00" }, lastRunAt: "2026-12-08T13:30:00Z" }))).toBe("done");
		expect(scheduleState(view({ enabled: false, rule: { freq: "once", runAt: "2026-12-08T19:00" } }))).toBe("paused");
		expect(scheduleState(view({ enabled: false }))).toBe("paused");
		expect(scheduleState(view({ enabled: false, rule: { freq: "daily", hour: 10, minute: 0, until: "2026-12-18" }, lastRunAt: "2026-12-18T04:30:00Z" }))).toBe("done");
		expect(scheduleState(view({ enabled: false, rule: { freq: "daily", hour: 10, minute: 0, until: "2026-12-18" }, lastRunAt: "2026-12-12T04:30:00Z" }))).toBe("paused");
	});

	it("accepts IANA time zones and rejects offsets, abbreviations, and unknown zones", () => {
		for (const zone of ["UTC", "Asia/Kolkata", "America/New_York", "Asia/Calcutta"]) expect(isTimeZone(zone), zone).toBe(true);
		for (const zone of ["+05:00", "EST", "Not/AZone", "Mars/Olympus_Mons", ""]) expect(isTimeZone(zone), zone).toBe(false);
	});

	it("formats 12-hour clock boundaries and English ordinal suffixes", () => {
		expect([clockText(0, 5), clockText(12, 0), clockText(19, 30), clockText(11, 59)]).toEqual(["12:05 AM", "12:00 PM", "7:30 PM", "11:59 AM"]);
		expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 31, 111].map(ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "31st", "111th"]);
	});

	it("describes each recurrence frequency and normalizes weekly day sets", () => {
		expect(describeRule({ freq: "once", runAt: "2026-12-08T19:00" })).toContain("8 Dec 2026");
		expect(describeRule({ freq: "once", runAt: "2026-12-08T19:00" })).toContain("7:00 PM");
		expect(describeRule({ freq: "once", runAt: "next Tuesday" })).toContain("next Tuesday");
		expect(describeRule({ freq: "hourly", minute: 0 })).not.toEqual(describeRule({ freq: "hourly", minute: 15 }));
		expect(describeRule({ freq: "hourly", minute: 15 })).toContain("15");

		const daily = describeRule({ freq: "daily", hour: 9, minute: 0 });
		expect(describeRule({ freq: "weekly", byweekday: [0, 1, 2, 3, 4, 5, 6], hour: 9, minute: 0 })).toBe(daily);
		expect(describeRule({ freq: "weekly", byweekday: [5, 4, 3, 2, 1, 1], hour: 9, minute: 0 })).toMatch(/weekday/i);
		const multiDay = describeRule({ freq: "weekly", byweekday: [0, 1, 3], hour: 9, minute: 0 });
		expect(multiDay.indexOf("Monday")).toBeLessThan(multiDay.indexOf("Wednesday"));
		expect(multiDay.indexOf("Wednesday")).toBeLessThan(multiDay.indexOf("Sunday"));
		expect(describeRule({ freq: "weekly", byweekday: [6, 0], hour: 9, minute: 0 })).toContain("Saturday");
		expect(describeRule({ freq: "weekly", byweekday: [1], hour: 9, minute: 0 })).toContain("Monday");

		const first = describeRule({ freq: "monthly", bymonthday: 1, hour: 18, minute: 0 });
		const thirtyFirst = describeRule({ freq: "monthly", bymonthday: 31, hour: 18, minute: 0 });
		expect(first).toContain("1st");
		expect(thirtyFirst).toContain("31st");
		expect(thirtyFirst).toMatch(/last day/i);
	});

	it("converts UTC instants into the target zone and pairs cadence with the zone", () => {
		expect(zonedRunText("2026-12-07T13:30:00Z", "Asia/Kolkata")).toContain("7:00 PM");
		expect(zonedRunText("2026-12-08T05:00:00Z", "America/New_York")).toContain("12:00 AM");
		expect(zoneName("America/New_York")).toBe("America/New York");
		const cadence = cadenceText({ freq: "daily", hour: 9, minute: 0 }, "Asia/Kolkata");
		expect(cadence).toContain("9:00 AM");
		expect(cadence).toContain("Asia/Kolkata");
	});
});
