/**
 * How connector failures read to the person and the model, and which ones are a refused
 * sign-in (401) or may pass by themselves. The failure a server or the network gave is the
 * cause of a ConnectorFailed, and is read from there.
 */
import { SdkErrorCode, SdkHttpError, UnauthorizedError } from "@modelcontextprotocol/client";
import { assert, describe, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import { ConnectorFailed, ConnectorProblem, describeError, isTransient, isUnauthorized, NeedsSignIn, sdkFailure } from "./errors.ts";
import { signature } from "./signature.ts";
import { resultText } from "./tools.ts";
import { inputProblems } from "./validate.ts";

const failed = (cause: unknown) => new ConnectorFailed({ operation: "call", cause });

describe("connector errors", () => {
	it("produces non-empty messages with relevant details for structured problems", () => {
		assert.isAbove(new NeedsSignIn().message.length, 0);
		assert.isAbove(new NeedsSignIn({ reason: "unreadable" }).message.length, 0);
		assert.include(new ConnectorProblem({ reason: "header-reserved", detail: "Host" }).message, "Host");
		assert.include(new ConnectorProblem({ reason: "header-name", detail: "" }).message, "empty");
		assert.isAbove(describeError(new ConnectorProblem({ reason: "not-found" })).length, 0);
	});

	it("redacts causes from ConnectorFailed.message, categorizes causes in describeError, and truncates long errors", () => {
		assert.isAbove(describeError(failed(new Cause.TimeoutError())).length, 0);
		assert.isAbove(describeError(failed(new Error("fetch failed", { cause: new Error("connect ECONNREFUSED") }))).length, 0);
		assert.include(describeError(failed(new Error("That address is on a private network."))).toLowerCase(), "private network");
		assert.isAbove(describeError(failed(new Error("HTTP 404"))).length, 0);
		assert.strictEqual(describeError(failed(new Error("x".repeat(400)))), `${"x".repeat(300)}…`);
		assert.notInclude(failed(new Error("secret text")).message, "secret");
	});

	it("knows a refused sign-in or key", () => {
		assert.isTrue(isUnauthorized(failed(new UnauthorizedError())));
		assert.isTrue(isUnauthorized(failed(new SdkHttpError(SdkErrorCode.ClientHttpAuthentication, "auth failed", { status: 401 }))));
		assert.isTrue(isUnauthorized(failed(new Error("HTTP 401"))));
		assert.isTrue(isUnauthorized(failed(new Error("Request failed", { cause: new Error("Unauthorized") }))));
		assert.isFalse(isUnauthorized(failed(new SdkHttpError(SdkErrorCode.SendFailed, "forbidden", { status: 403 }))));
		assert.isFalse(isUnauthorized(failed(new Error("HTTP 403"))));
		assert.isFalse(isUnauthorized(new NeedsSignIn()));
	});

	it("knows a failure that may pass by itself", () => {
		assert.isTrue(isTransient(failed(new Cause.TimeoutError())));
		assert.isTrue(isTransient(failed(new SdkHttpError(SdkErrorCode.SendFailed, "bad gateway", { status: 502 }))));
		assert.isTrue(isTransient(failed(new Error("HTTP 503"))));
		assert.isTrue(isTransient(failed(new Error("fetch failed", { cause: new Error("ECONNRESET") }))));
		assert.isFalse(isTransient(failed(new Error("HTTP 401"))));
	});

	it("keeps a problem that the OAuth provider threw inside the SDK", () => {
		const problem = new ConnectorProblem({ reason: "no-verifier" });
		assert.strictEqual(sdkFailure("sign-in")(problem), problem);
		assert.instanceOf(sdkFailure("sign-in")(new Error("x")), ConnectorFailed);
	});
});

describe("MCP tool result formatting, signatures, and validation", () => {
	it("formats non-text result content parts with placeholders and resource metadata", () => {
		const { text } = resultText({
			content: [
				{ type: "image", mimeType: "image/png" },
				{ type: "audio", mimeType: undefined },
				{ type: "resource", resource: { uri: "file:///a", text: "inside" } },
				{ type: "resource", resource: { uri: "file:///b" } },
				{ type: "resource_link", uri: "https://x.example/c" },
				{ type: "resource_link", uri: "https://x.example/d", name: "D" },
			],
		});
		const parts = text.split("\n\n");
		assert.lengthOf(parts, 6);
		assert.include(parts[0], "image/png");
		assert.include(parts[1], "audio");
		assert.strictEqual(parts[2], "inside");
		assert.include(parts[3], "file:///b");
		assert.include(parts[4], "https://x.example/c");
		assert.include(parts[5], "D");
		assert.include(parts[5], "https://x.example/d");
	});

	it("renders tool signatures for schemas with properties, empty schemas, and allOf", () => {
		assert.include(signature("find", { properties: { q: { type: "string" } } }), "q");
		assert.strictEqual(signature("any", {}), "any(unknown)");
		assert.include(signature("both", { allOf: [{ type: "object", properties: { a: { type: "string" } } }, { type: "string" }] }), "&");
	});

	it("reports invalid enum values in inputProblems", () => {
		const problems = inputProblems({ type: "object", properties: { size: { enum: ["s", "m"] } } }, { size: "xl" });
		assert.lengthOf(problems, 1);
		assert.include(problems[0], "input.size");
		assert.include(problems[0], '"s"');
		assert.include(problems[0], '"m"');
	});
});
