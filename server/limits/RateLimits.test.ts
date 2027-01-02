/**
 * The per-person rate limits, with the TestClock: the windows, the wait in seconds, and
 * other people unaffected.
 */
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import * as RateLimits from "./RateLimits.ts";
import { LIMITS } from "./RateLimits.ts";

const take = (limit: RateLimits.LimitName, key: string) => RateLimits.RateLimits.use((limits) => limits.take(limit, key));

describe("RateLimits", () => {
	it.effect("enforces the short chat window, reports wait time, and isolates other people and limits", () =>
		Effect.gen(function* () {
			const [shortWindow] = LIMITS.chat;
			const windowSeconds = shortWindow.ms / 1000;
			for (let i = 0; i < shortWindow.max; i++) {
				assert.strictEqual(yield* take("chat", "ana"), 0);
				yield* TestClock.adjust("1 second");
			}
			const expectedWait = windowSeconds - shortWindow.max;
			assert.strictEqual(yield* take("chat", "ana"), expectedWait);
			// Someone else, and another limit, are not affected.
			assert.strictEqual(yield* take("chat", "ben"), 0);
			assert.strictEqual(yield* take("search", "ana"), 0);
			yield* TestClock.adjust(`${expectedWait} seconds`);
			assert.strictEqual(yield* take("chat", "ana"), 0);
		}).pipe(Effect.provide(RateLimits.layer)),
	);

	it.effect("enforces both the short and daily upload windows", () =>
		Effect.gen(function* () {
			const [shortWindow, dailyWindow] = LIMITS.upload;
			const batches = Math.ceil(dailyWindow.max / shortWindow.max);
			const shortSeconds = shortWindow.ms / 1000;
			const dailySeconds = dailyWindow.ms / 1000;
			let sent = 0;
			for (let batch = 0; batch < batches; batch++) {
				const count = Math.min(shortWindow.max, dailyWindow.max - sent);
				for (let i = 0; i < count; i++) {
					assert.strictEqual(yield* take("upload", "ana"), 0);
					sent++;
				}
				if (batch === 0 && sent < dailyWindow.max) assert.strictEqual(yield* take("upload", "ana"), shortSeconds);
				yield* TestClock.adjust(`${shortSeconds} seconds`);
			}
			const elapsed = batches * shortSeconds;
			const remaining = dailySeconds - elapsed;
			assert.strictEqual(yield* take("upload", "ana"), remaining);
			assert.strictEqual(yield* take("upload", "ben"), 0);
			yield* TestClock.adjust(`${remaining} seconds`);
			assert.strictEqual(yield* take("upload", "ana"), 0);
		}).pipe(Effect.provide(RateLimits.layer)),
	);

	it.effect("a refused use is not counted", () =>
		Effect.gen(function* () {
			const [window] = LIMITS.creditRequest;
			const windowSeconds = window.ms / 1000;
			const halfSeconds = windowSeconds / 2;
			for (let i = 0; i < window.max; i++) assert.strictEqual(yield* take("creditRequest", "ana"), 0);
			assert.strictEqual(yield* take("creditRequest", "ana"), windowSeconds);
			yield* TestClock.adjust(`${halfSeconds} seconds`);
			assert.strictEqual(yield* take("creditRequest", "ana"), halfSeconds);
			yield* TestClock.adjust(`${halfSeconds} seconds`);
			// All uses left the window together; the refusals in between did not count.
			for (let i = 0; i < window.max; i++) assert.strictEqual(yield* take("creditRequest", "ana"), 0);
		}).pipe(Effect.provide(RateLimits.layer)),
	);

	it.effect("enforces the rolling hourly sendEmail window", () =>
		Effect.gen(function* () {
			const [window] = LIMITS.sendEmail;
			const windowSeconds = window.ms / 1000;
			for (let i = 0; i < window.max; i++) {
				assert.strictEqual(yield* take("sendEmail", "ana"), 0);
				yield* TestClock.adjust("1 minute");
			}
			const expectedWait = windowSeconds - window.max * 60;
			assert.strictEqual(yield* take("sendEmail", "ana"), expectedWait);
			assert.strictEqual(yield* take("sendEmail", "ben"), 0);
			yield* TestClock.adjust(`${expectedWait} seconds`);
			// Only the first use has left the rolling window.
			assert.strictEqual(yield* take("sendEmail", "ana"), 0);
			assert.strictEqual(yield* take("sendEmail", "ana"), 60);
		}).pipe(Effect.provide(RateLimits.layer)),
	);

	it.effect("the longer window holds when the short one is free", () =>
		Effect.gen(function* () {
			const [shortWindow, longWindow] = LIMITS.chat;
			const rounds = Math.ceil(longWindow.max / shortWindow.max);
			const shortSeconds = shortWindow.ms / 1000;
			const longSeconds = longWindow.ms / 1000;
			let allowed = 0;
			for (let round = 0; round < rounds; round++) {
				for (let i = 0; i < shortWindow.max; i++) if ((yield* take("chat", "ana")) === 0) allowed++;
				yield* TestClock.adjust(`${shortSeconds} seconds`);
			}
			assert.strictEqual(allowed, longWindow.max);
			assert.strictEqual(yield* take("chat", "ana"), longSeconds - rounds * shortSeconds);
		}).pipe(Effect.provide(RateLimits.layer)),
	);

	it("keeps the plain windows (RateLimit) as before", () => {
		const limit = new RateLimits.RateLimit([{ max: 2, ms: 60_000 }]);
		assert.strictEqual(limit.take("ana", 0), 0);
		assert.strictEqual(limit.take("ana", 1_000), 0);
		assert.strictEqual(limit.take("ana", 2_000), 58);
		assert.strictEqual(limit.take("ben", 2_000), 0);
		assert.strictEqual(limit.take("ana", 60_001), 0);
	});
});
