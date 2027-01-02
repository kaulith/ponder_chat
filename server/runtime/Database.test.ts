/**
 * Ponder's database contracts on a real Postgres: statement span naming (dropped by
 * tracing/setup.ts) and the health check's ping. Runs when TEST_DATABASE_URL is set.
 */
import { assert, describe, it } from "@effect/vitest";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Tracer from "effect/Tracer";
import * as PonderConfig from "../config.ts";
import { SQL_STATEMENT_SPAN } from "../tracing/setup.ts";
import * as Database from "./Database.ts";

const url = process.env.TEST_DATABASE_URL;
const layer = Database.layer.pipe(Layer.provide(PonderConfig.layerFromEnv(url ? { DATABASE_URL: url } : {})));

describe.skipIf(!url)("Database contracts", () => {
	it.layer(layer, { excludeTestServices: true })((it) => {
		it.effect("names a statement's span as tracing/setup.ts expects, so its sampler drops it", () =>
			Effect.gen(function* () {
				const sql = yield* PgClient.PgClient;
				const names: string[] = [];
				const recording = Tracer.make({ span: (options) => (names.push(options.name), Tracer.nativeTracer.span(options)) });
				yield* sql`select 1`.pipe(Effect.withTracer(recording));
				assert.deepStrictEqual(names, [SQL_STATEMENT_SPAN]);
			}),
		);

		it.effect("answers the health check's ping", () => Database.ping);
	});
});
