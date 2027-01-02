/**
 * The app's settings row on a real Postgres (TEST_DATABASE_URL, vitest.config.ts),
 * isolated in a per-file schema dropped in afterAll.
 */
import { afterAll, assert, describe, it } from "@effect/vitest";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PonderConfig from "../config.ts";
import * as Database from "../runtime/Database.ts";
import * as Settings from "./Settings.ts";

const base = process.env.TEST_DATABASE_URL;
const schema = `test_settings_${Math.random().toString(36).slice(2, 10)}`;
const url = base !== undefined ? `${base}${base.includes("?") ? "&" : "?"}options=${encodeURIComponent(`-csearch_path=${schema}`)}` : undefined;
const layer = Settings.layer.pipe(
	Layer.provideMerge(Database.layer),
	Layer.provide(PonderConfig.layerFromEnv({ ...(url !== undefined ? { DATABASE_URL: url } : {}), CHAT_DAILY_CREDITS: "250", CHAT_CREDITS_PER_USD: "2000" })),
);

describe.skipIf(base === undefined)("Settings", () => {
	afterAll(() =>
		Effect.runPromise(
			Effect.gen(function* () {
				const sql = yield* PgClient.PgClient;
				yield* sql`drop schema if exists ${sql.literal(schema)} cascade`;
			}).pipe(Effect.provide(layer)),
		),
	);

	it.layer(layer, { excludeTestServices: true })((it) => {
		it.effect("migrates twice, and fills the row once", () =>
			Effect.gen(function* () {
				const settings = yield* Settings.Settings;
				const sql = yield* PgClient.PgClient;
				yield* sql`create schema ${sql.literal(schema)}`;
				yield* settings.migrate;
				yield* settings.migrate;
				const rows = yield* sql<{ count: number }>`select count(*)::int as count from settings`;
				assert.deepStrictEqual(rows, [{ count: 1 }]);
				const current = yield* settings.get;
				assert.include(Settings.AUTO_COST_TIERS, current.autoCostTier);
				assert.isNull(current.orgDailyCredits);
			}),
		);

		it.effect("shows a change at once, and keeps the default compaction model without one", () =>
			Effect.gen(function* () {
				const settings = yield* Settings.Settings;
				const sql = yield* PgClient.PgClient;
				yield* settings.update({ defaultDailyCredits: 321, creditsPerUsd: 1234 }, "test-admin");
				yield* settings.setPdfTextOnServer(false, "test-admin");
				yield* settings.setAutoCostTier("high", "test-admin");
				yield* settings.setSchedulesEnabled(false, "test-admin");
				yield* settings.setMaxSchedulesPerUser(25, "test-admin");
				yield* settings.setTimezone("Europe/London", "test-admin");
				yield* settings.setOrgDailyCredits(40_000, "test-admin");
				yield* sql`update settings set compaction_model = null where id = 1`;
				yield* settings.setCompactionModel("z-ai/glm-5.3", "test-admin");
				yield* settings.setTitleModel("openai/gpt-zdr", "test-admin");
				yield* settings.setSuggestionsModel("z-ai/glm-5.3", "test-admin");
				yield* settings.setSuggestionsUseChatModel(true, "test-admin");
				assert.deepInclude(yield* settings.get, {
					defaultDailyCredits: 321,
					creditsPerUsd: 1234,
					orgDailyCredits: 40_000,
					pdfTextOnServer: false,
					compactionModel: "z-ai/glm-5.3",
					titleModel: "openai/gpt-zdr",
					suggestionsModel: "z-ai/glm-5.3",
					suggestionsUseChatModel: true,
					autoCostTier: "high",
					schedulesEnabled: false,
					maxSchedulesPerUser: 25,
					timezone: "Europe/London",
				});
				// A change made elsewhere shows after the cache's 5 seconds; one made here, at once.
				yield* sql`update settings set compaction_model = null where id = 1`;
				assert.strictEqual((yield* settings.get).compactionModel, "z-ai/glm-5.3");
				yield* settings.setPdfTextOnServer(false, "test-admin");
				assert.strictEqual((yield* settings.get).compactionModel, Settings.DEFAULT_COMPACTION_MODEL);
			}),
		);
	});
});
