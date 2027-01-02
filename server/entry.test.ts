import { describe, expect, it } from "vitest";
import entry from "./entry.ts";

describe("server/entry", () => {
	it("sets Node keepAliveTimeout above the 5s default and headersTimeout above it", () => {
		expect(entry.node.keepAliveTimeout).toBeGreaterThan(5_000);
		expect(entry.node.headersTimeout).toBeGreaterThan(entry.node.keepAliveTimeout);
	});
});
