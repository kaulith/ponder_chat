/**
 * Security and authorization middleware invariants on the Hono route table (server/app.ts).
 * Verifies guard ordering rather than snapshotting every route and handler name.
 */
import { describe, expect, it } from "@effect/vitest";
import { inspectRoutes } from "hono/dev";
import app from "./app.ts";

const PUBLIC_API_ROUTES = new Set(["GET /api/brand", "GET /api/brand/logo/:theme", "GET /api/sign-in", "GET /api/auth/*", "POST /api/auth/*"]);

const ANY_ADMIN_PREFIXES = ["/api/admin/me", "/api/admin/teams"];

describe("the route table security guards", () => {
	const entries = inspectRoutes(app);
	const routes = entries.map((entry, index) => ({ ...entry, index })).filter((entry) => !entry.isMiddleware);

	const findMiddleware = (predicate: (entry: (typeof entries)[number]) => boolean) => entries.findIndex((entry) => entry.isMiddleware && predicate(entry));

	it("runs embedHostFirst and secureHeaders before every route", () => {
		const firstRoute = routes[0]?.index ?? -1;
		const embedHost = findMiddleware((entry) => entry.path === "/*" && entry.name === "embedHostFirst");
		const headers = findMiddleware((entry) => entry.path === "/*" && entry.name === "secureHeaders");
		expect(firstRoute).toBeGreaterThanOrEqual(0);
		expect(embedHost).toBeGreaterThanOrEqual(0);
		expect(headers).toBeGreaterThanOrEqual(0);
		expect(embedHost).toBeLessThan(firstRoute);
		expect(headers).toBeLessThan(firstRoute);
	});

	it("guards every /_internal/* route with the internal middleware", () => {
		const guard = findMiddleware((entry) => entry.path === "/_internal/*");
		expect(guard).toBeGreaterThanOrEqual(0);
		const internal = routes.filter((route) => route.path.startsWith("/_internal/"));
		expect(internal.length).toBeGreaterThan(0);
		for (const route of internal) expect(guard, `${route.method} ${route.path}`).toBeLessThan(route.index);
	});

	it("guards POST /api/auth/oauth2/consent with guardOAuthConsent before /api/auth/*", () => {
		const consentGuard = findMiddleware((entry) => entry.method === "POST" && entry.path === "/api/auth/oauth2/consent" && entry.name === "guardOAuthConsent");
		const authPost = routes.find((route) => route.method === "POST" && route.path === "/api/auth/*");
		expect(consentGuard).toBeGreaterThanOrEqual(0);
		expect(authPost).toBeDefined();
		if (authPost === undefined) throw new Error("POST /api/auth/* missing");
		expect(consentGuard).toBeLessThan(authPost.index);
	});

	it("guards every non-public /api/* route with csrf and session middleware", () => {
		const csrf = findMiddleware((entry) => entry.path === "/api/*" && entry.name === "csrf");
		const apiGuards = entries.map((entry, index) => ({ ...entry, index })).filter((entry) => entry.isMiddleware && entry.path === "/api/*");
		expect(csrf).toBeGreaterThanOrEqual(0);
		// csrf + session middleware(s) on /api/*
		expect(apiGuards.length).toBeGreaterThanOrEqual(2);
		const lastApiGuard = apiGuards.at(-1)?.index ?? -1;
		expect(lastApiGuard).toBeGreaterThanOrEqual(0);

		const apiRoutes = routes.filter((route) => route.path.startsWith("/api/"));
		expect(apiRoutes.length).toBeGreaterThan(0);
		for (const route of apiRoutes) {
			const key = `${route.method} ${route.path}`;
			if (PUBLIC_API_ROUTES.has(key)) continue;
			expect(lastApiGuard, key).toBeLessThan(route.index);
		}
	});

	it("guards every /api/admin/* route with requireOrgAdmin except /api/admin/me and /api/admin/teams*", () => {
		const anyAdminMe = findMiddleware((entry) => entry.path === "/api/admin/me" && entry.name === "requireAnyAdmin");
		const anyAdminTeams = findMiddleware((entry) => entry.path === "/api/admin/teams/*" && entry.name === "requireAnyAdmin");
		const orgAdmin = findMiddleware((entry) => entry.path === "/api/admin/*" && entry.name === "requireOrgAdmin");
		expect(anyAdminMe).toBeGreaterThanOrEqual(0);
		expect(anyAdminTeams).toBeGreaterThanOrEqual(0);
		expect(orgAdmin).toBeGreaterThanOrEqual(0);

		const adminRoutes = routes.filter((route) => route.path.startsWith("/api/admin/"));
		expect(adminRoutes.length).toBeGreaterThan(0);
		for (const route of adminRoutes) {
			const key = `${route.method} ${route.path}`;
			if (route.path === "/api/admin/me") {
				expect(anyAdminMe, key).toBeLessThan(route.index);
			} else if (ANY_ADMIN_PREFIXES.some((prefix) => route.path === prefix || route.path.startsWith(`${prefix}/`))) {
				expect(anyAdminTeams, key).toBeLessThan(route.index);
			} else {
				expect(orgAdmin, key).toBeLessThan(route.index);
			}
		}
	});

	it("guards every workspace dashboard route with dashboardsOn", () => {
		const dashboardsRoot = findMiddleware((entry) => entry.path === "/api/workspaces/:id/dashboards" && entry.name === "dashboardsOn");
		const dashboardsSub = findMiddleware((entry) => entry.path === "/api/workspaces/:id/dashboards/*" && entry.name === "dashboardsOn");
		expect(dashboardsRoot).toBeGreaterThanOrEqual(0);
		expect(dashboardsSub).toBeGreaterThanOrEqual(0);
		const dashboardRoutes = routes.filter((route) => route.path.startsWith("/api/workspaces/:id/dashboards"));
		expect(dashboardRoutes.length).toBeGreaterThan(0);
		for (const route of dashboardRoutes) {
			const guard = route.path === "/api/workspaces/:id/dashboards" ? dashboardsRoot : dashboardsSub;
			expect(guard, `${route.method} ${route.path}`).toBeLessThan(route.index);
		}
	});

	it("enforces body/upload size limits before upload and chat endpoints", () => {
		const limited: ReadonlyArray<[method: string, path: string, guard: string]> = [
			["POST", "/api/files", "uploadLimit"],
			["POST", "/api/workspaces/:id/documents", "documentUploadLimit"],
			["PUT", "/api/admin/branding/logo/:theme", "bodyLimit"],
			["POST", "/api/chat", "bodyLimit"],
		];
		for (const [method, path, guardName] of limited) {
			const guard = findMiddleware((entry) => entry.method === method && entry.path === path && entry.name === guardName);
			const route = routes.find((entry) => entry.method === method && entry.path === path);
			expect(guard, `${method} ${path} (${guardName})`).toBeGreaterThanOrEqual(0);
			expect(route, `${method} ${path}`).toBeDefined();
			if (route === undefined) throw new Error(`${method} ${path} missing`);
			expect(guard, `${method} ${path}`).toBeLessThan(route.index);
		}
	});
});
