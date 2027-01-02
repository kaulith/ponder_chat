/**
 * The connectors API and the OAuth callback (routes.ts) through Hono, on a runtime of
 * stand-in services: what each route asks of Connectors, how each kind of failure is
 * answered (a problem the person can fix is a 400, anything else a 502), and the callback
 * page's message for each way a sign-in can end. Connectors itself has its own tests.
 */
import { afterAll, afterEach, assert, describe, it } from "@effect/vitest";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import { Hono } from "hono";
import { z } from "zod";
import type { SignInMessage } from "../../shared/connectors.ts";
import type { SignedInEnv } from "../auth.ts";
import * as Auth from "../auth/Auth.ts";
import * as PonderConfig from "../config.ts";
import * as RateLimits from "../limits/RateLimits.ts";
import * as NetGuard from "../net/NetGuard.ts";
import type { runtime } from "../runtime/runtime.ts";
import { expected, jsonBody, parseJson } from "../test-json.ts";
import * as ConnectorStore from "./ConnectorStore.ts";
import * as Connectors from "./Connectors.ts";
import { ConnectorFailed, ConnectorProblem, NeedsSignIn } from "./errors.ts";
import { connectorsApi, oauthCallback } from "./routes.ts";
import * as WorkspaceConnectors from "./WorkspaceConnectors.ts";

type Service = Connectors.Connectors["Service"];
type WorkspaceService = WorkspaceConnectors.WorkspaceConnectors["Service"];
type Stubs = { connectors?: Partial<Service>; workspaceConnectors?: Partial<WorkspaceService>; session?: string | null };

/** A service with only the methods a test needs: a call to any other is a defect. */
const stub = <I, S>(tag: Context.Key<I, S>, impl: Partial<S>) => Layer.succeed(tag, expected<S>(impl));

const RUNTIME = Symbol.for("ponder.runtime");
let installed: ReturnType<typeof runtime> | undefined;
let calls: unknown[][] = [];
let logs: string[] = [];
const called = (name: string, ...args: unknown[]) => Effect.sync(() => void calls.push([name, ...args]));
const callsTo = (name: string) => calls.filter(([one]) => one === name).map(([, ...args]) => args);

const view = (id: string) => expected<Connectors.ConnectorView>({ id, name: `Connector ${id}` });

/** Makes the app's runtime one of stand-ins, with the test's changes to them. */
function install({ connectors = {}, workspaceConnectors = {}, session = "ana" }: Stubs = {}) {
	const logger = Logger.make(({ message }) => logs.push((Array.isArray(message) ? message : [message]).map(String).join(" ")));
	const layer = Layer.mergeAll(
		stub(Connectors.Connectors, {
			listConnectors: (user) => Effect.as(called("list", user), [view("c1")]),
			addConnector: (user, origin, input) => Effect.as(called("add", user, origin, input), { connector: view("c2") }),
			signInAgain: (user, origin, id) => Effect.as(called("signInAgain", user, origin, id), { authorizeUrl: `https://auth.example.org/authorize?for=${id}` }),
			refreshConnector: (user, id) => Effect.as(called("refresh", user, id), view(id)),
			changeConnector: (user, id, change) => Effect.as(called("change", user, id, change), view(id)),
			removeConnector: (user, id) => Effect.as(called("remove", user, id), id === "c1"),
			completeSignIn: (user, params) => Effect.as(called("complete", user, params), { id: "c9" }),
			...connectors,
		}),
		stub(WorkspaceConnectors.WorkspaceConnectors, {
			completeSignIn: (user, params) => Effect.as(called("complete", user, params), { id: "c9" }),
			...workspaceConnectors,
		}),
		stub(ConnectorStore.ConnectorStore, { takeSignIn: (state, user) => Effect.as(called("takeSignIn", state, user), Option.none()) }),
		stub(Auth.Auth, {
			getSession: () => Effect.succeed(session === null ? Option.none() : Option.some(expected<Auth.Session>({ user: { id: session } }))),
		}),
		stub(RateLimits.RateLimits, { take: () => Effect.succeed(0) }),
		stub(NetGuard.NetGuard, { mcpUrlProblem: () => Option.some("That address is on a private network.") }),
		stub(PonderConfig.PonderConfig, { hosts: ["chat.example.org"] }),
		Logger.layer([logger]),
	);
	void installed?.dispose();
	installed = expected<ReturnType<typeof runtime>>(ManagedRuntime.make(layer));
	Reflect.set(globalThis, RUNTIME, installed);
}

afterEach(() => {
	calls = [];
	logs = [];
});
afterAll(async () => {
	await installed?.dispose();
	Reflect.deleteProperty(globalThis, RUNTIME);
});

const app = new Hono<SignedInEnv>()
	.get("/oauth/mcp/callback", oauthCallback)
	.use("/api/*", async (c, next) => {
		c.set("user", expected<SignedInEnv["Variables"]["user"]>({ id: "ana", email: "ana@example.invalid", name: "Ana" }));
		await next();
	})
	.route("/api/connectors", connectorsApi);

async function call<Body = unknown>(method: string, path: string, json?: unknown) {
	const headers: Record<string, string> = { host: "chat.example.org" };
	if (json !== undefined) headers["Content-Type"] = "application/json";
	const response = await app.request(`/api/connectors${path}`, { method, headers, body: json === undefined ? undefined : JSON.stringify(json) });
	return { status: response.status, body: await jsonBody<Body>(response) };
}

/** The callback page, and the message its script sends to Ponder's other pages. */
async function callback(query: string) {
	const response = await app.request(`/oauth/mcp/callback${query}`);
	const html = await response.text();
	const data = /const message = (.*);\n/.exec(html)?.[1] ?? "null";
	const back = /location\.replace\("\/\?" \+ (".*")\), 400\)/.exec(html)?.[1] ?? '""';
	return { response, html, message: parseJson<SignInMessage>(data), back: new URLSearchParams(parseJson<string>(back)) };
}

const fails =
	<E>(error: E) =>
	() =>
		Effect.fail(error);

describe("the connectors API", () => {
	it("lists the person's connectors", async () => {
		install();
		assert.deepStrictEqual(await call("GET", ""), { status: 200, body: { connectors: [{ id: "c1", name: "Connector c1" }] } });
		assert.deepStrictEqual(callsTo("list"), [["ana"]]);
	});

	it("probes an address, and answers what is wrong with it", async () => {
		install();
		assert.deepStrictEqual(await call("POST", "/probe", { url: " http://10.0.0.1/mcp " }), { status: 200, body: { ok: false, message: "That address is on a private network." } });
	});

	it("adds a connector with links to the person's address, and the defaults filled in", async () => {
		install();
		const answer = await call("POST", "", { name: " Docs ", url: "https://mcp.example.org/mcp", auth: "none" });
		assert.deepStrictEqual(answer, { status: 200, body: { connector: { id: "c2", name: "Connector c2" } } });
		assert.deepStrictEqual(callsTo("add"), [
			["ana", "https://chat.example.org", { name: "Docs", url: "https://mcp.example.org/mcp", transport: "http", auth: "none", headers: [] }],
		]);
	});

	it("refuses a connector with no name or URL before calling the service", async () => {
		install();
		const noName = await call<{ error: string }>("POST", "", { name: " ", url: "https://mcp.example.org", auth: "none" });
		assert.strictEqual(noName.status, 400);
		assert.isString(noName.body.error);
		const noUrl = await call<{ error: string }>("POST", "", { name: "Docs", url: "", auth: "none" });
		assert.strictEqual(noUrl.status, 400);
		assert.isString(noUrl.body.error);
		assert.deepStrictEqual(calls, []);
	});

	it("starts a sign-in again", async () => {
		install();
		assert.deepStrictEqual(await call("POST", "/c1/sign-in"), { status: 200, body: { authorizeUrl: "https://auth.example.org/authorize?for=c1" } });
		assert.deepStrictEqual(callsTo("signInAgain"), [["ana", "https://chat.example.org", "c1"]]);
	});

	it("refreshes a connector's tools", async () => {
		install();
		assert.deepStrictEqual(await call("POST", "/c1/refresh"), { status: 200, body: { connector: { id: "c1", name: "Connector c1" } } });
	});

	it("changes a connector's name, state and rules", async () => {
		install();
		const change = { name: " Renamed ", enabled: false, rules: { search: "allow", write: null } };
		assert.strictEqual((await call("PATCH", "/c1", change)).status, 200);
		assert.deepStrictEqual(callsTo("change"), [["ana", "c1", { name: "Renamed", enabled: false, rules: { search: "allow", write: null } }]]);
		assert.strictEqual((await call("PATCH", "/c1", { rules: { search: "sometimes" } })).status, 400);
	});

	it("removes a connector, and answers 400 for one that is not the person's", async () => {
		install();
		assert.deepStrictEqual(await call("DELETE", "/c1"), { status: 200, body: { ok: true } });
		const missing = await call<{ error: string }>("DELETE", "/c404");
		assert.strictEqual(missing.status, 400);
		assert.isString(missing.body.error);
	});

	describe("failures", () => {
		it("answers a problem the person can fix as a 400 with its detail", async () => {
			install({ connectors: { addConnector: fails(new ConnectorProblem({ reason: "header-name", detail: "X Bad" })) } });
			const res = await call<{ error: string }>("POST", "", { name: "Docs", url: "https://mcp.example.org", auth: "headers" });
			assert.strictEqual(res.status, 400);
			assert.include(res.body.error, "X Bad");
		});

		it("answers an ended sign-in as a 400", async () => {
			install({ connectors: { refreshConnector: fails(new NeedsSignIn({})) } });
			const res = await call<{ error: string }>("POST", "/c1/refresh");
			assert.strictEqual(res.status, 400);
			assert.isString(res.body.error);
		});

		it("answers a server's malformed reply, which the MCP SDK checks with zod, as a 400 with zod's message", async () => {
			const invalid = z.object({ tools: z.array(z.string(), { message: "The server's tools are not a list." }) }).safeParse({ tools: 1 });
			assert.isFalse(invalid.success);
			install({ connectors: { refreshConnector: fails(new ConnectorFailed({ operation: "list", cause: invalid.error })) } });
			assert.deepStrictEqual(await call("POST", "/c1/refresh"), { status: 400, body: { error: "The server's tools are not a list." } });
		});

		it("answers a zod error with no issue, even as a defect, as a 400", async () => {
			install({ connectors: { refreshConnector: () => Effect.die(new z.ZodError([])) } });
			const res = await call<{ error: string }>("POST", "/c1/refresh");
			assert.strictEqual(res.status, 400);
			assert.isString(res.body.error);
		});

		it("answers any other failure as a 502 with a short reason, and logs it", async () => {
			install({ connectors: { signInAgain: fails(new ConnectorFailed({ operation: "sign-in", cause: new Error("fetch failed") })) } });
			const res = await call<{ error: string }>("POST", "/c1/sign-in");
			assert.strictEqual(res.status, 502);
			assert.isString(res.body.error);
			assert.isTrue(logs.some((line) => line.includes("connectors:")));
		});

		it("does not answer an interrupted request as a failure of the server", async () => {
			install({ connectors: { listConnectors: () => Effect.interrupt } });
			assert.strictEqual((await app.request("/api/connectors")).status, 500);
		});
	});
});

describe("the OAuth callback", () => {
	it("completes the sign-in, tells the other pages, and goes back to the connector", async () => {
		install();
		const { response, message, back } = await callback("?code=the-code&state=s1&iss=https%3A%2F%2Fauth.example.org");
		assert.strictEqual(response.status, 200);
		assert.strictEqual(response.headers.get("Cache-Control"), "no-store");
		assert.strictEqual(response.headers.get("Referrer-Policy"), "no-referrer");
		assert.deepStrictEqual(message, { type: "ponder:connector-sign-in", ok: true, id: "c9", state: "s1" });
		assert.deepStrictEqual(Object.fromEntries(back), { settings: "connectors", connector: "c9" });
		assert.deepStrictEqual(callsTo("complete"), [["ana", { state: "s1", code: "the-code", issuer: "https://auth.example.org" }]]);
	});

	it("asks a person who is not signed in to sign in first", async () => {
		install({ session: null });
		const { message, back } = await callback("?code=c&state=s1");
		assert.strictEqual(message.type, "ponder:connector-sign-in");
		assert.strictEqual(message.ok, false);
		assert.strictEqual(message.state, "s1");
		assert.isString(message.error);
		assert.strictEqual(back.get("connector_error"), message.error);
		assert.deepStrictEqual(calls, []);
	});

	it("drops a cancelled sign-in, and says nothing was saved", async () => {
		install();
		const { message } = await callback("?error=access_denied&state=s2");
		assert.strictEqual(message.ok, false);
		assert.isString(message.error);
		assert.deepStrictEqual(callsTo("takeSignIn"), [["s2", "ana"]]);
	});

	it("passes on the server's description of its error, or else its code", async () => {
		install();
		assert.include((await callback("?error=server_error&error_description=Try%20later")).message.error ?? "", "Try later");
		assert.include((await callback("?error=server_error")).message.error ?? "", "server_error");
		// No state: there is no sign-in to drop, and the message carries none.
		assert.deepStrictEqual(calls, []);
		assert.notProperty((await callback("?error=x")).message, "state");
	});

	it("refuses a callback with no code or no state", async () => {
		install();
		const noCode = (await callback("?state=s3")).message;
		assert.strictEqual(noCode.ok, false);
		assert.isString(noCode.error);
		const noState = (await callback("?code=c")).message;
		assert.strictEqual(noState.ok, false);
		assert.isString(noState.error);
		assert.deepStrictEqual(calls, []);
	});

	it("shows why the sign-in could not complete, and logs it", async () => {
		install({ workspaceConnectors: { completeSignIn: fails(new ConnectorProblem({ reason: "sign-in-expired" })) } });
		const { message } = await callback("?code=c&state=s4");
		assert.strictEqual(message.ok, false);
		assert.strictEqual(message.state, "s4");
		assert.isString(message.error);
		assert.isTrue(logs.some((line) => line.includes("connectors: sign-in:")));
	});

	it("returns workspace details and redirects back to the workspace for workspace connector sign-ins", async () => {
		install({
			workspaceConnectors: {
				completeSignIn: (user, params) =>
					Effect.as(called("complete", user, params), {
						id: "conn-1",
						scope: "workspace" as const,
						sharedConnectorId: "wc-1",
						workspaceId: "w-1",
						workspaceSlug: "design",
					}),
			},
		});
		const { response, message, back } = await callback("?code=ws-code&state=ws1");
		assert.strictEqual(response.status, 200);
		assert.deepStrictEqual(message, {
			type: "ponder:connector-sign-in",
			ok: true,
			id: "conn-1",
			state: "ws1",
			scope: "workspace",
			sharedConnectorId: "wc-1",
			workspaceId: "w-1",
		});
		assert.deepStrictEqual(Object.fromEntries(back), { w: "design", workspace_connector: "wc-1" });
	});

	it("redirects back to the workspace when a workspace connector sign-in is cancelled", async () => {
		const taken: ConnectorStore.SignIn = {
			connectionId: null,
			sharedConnectorId: "wc-2",
			secret: {
				redirectUrl: "https://chat.example.org/oauth/mcp/callback",
				credentials: {},
				shared: { scope: "workspace", connectorId: "wc-2", workspaceId: "w-2", workspaceSlug: "eng" },
			},
		};
		// Install with takeSignIn returning the workspace target so cancelled redirects return to the workspace.
		const layer = Layer.mergeAll(
			stub(Connectors.Connectors, {}),
			stub(WorkspaceConnectors.WorkspaceConnectors, {}),
			stub(ConnectorStore.ConnectorStore, { takeSignIn: (state, user) => Effect.as(called("takeSignIn", state, user), Option.some(taken)) }),
			stub(Auth.Auth, { getSession: () => Effect.succeed(Option.some(expected<Auth.Session>({ user: { id: "ana" } }))) }),
			stub(RateLimits.RateLimits, { take: () => Effect.succeed(0) }),
			stub(NetGuard.NetGuard, { mcpUrlProblem: () => Option.none() }),
			stub(PonderConfig.PonderConfig, { hosts: ["chat.example.org"] }),
			Logger.layer([]),
		);
		void installed?.dispose();
		installed = expected<ReturnType<typeof runtime>>(ManagedRuntime.make(layer));
		Reflect.set(globalThis, RUNTIME, installed);
		const { message, back } = await callback("?error=access_denied&state=ws2");
		assert.strictEqual(message.ok, false);
		assert.isString(message.error);
		assert.strictEqual(message.scope, "workspace");
		assert.strictEqual(message.workspaceId, "w-2");
		assert.strictEqual(message.sharedConnectorId, "wc-2");
		assert.strictEqual(back.get("w"), "eng");
		assert.strictEqual(back.get("connector_error"), message.error);
	});

	it("escapes a value that could close the script tag", async () => {
		install();
		const { html, message } = await callback(`?error=x&error_description=${encodeURIComponent("</script><script>alert(1)</script>")}`);
		assert.notInclude(html, "</script><script>alert(1)");
		assert.include(message.error ?? "", "</script><script>alert(1)</script>");
	});

	it("does not answer an interrupted sign-in", async () => {
		install({ workspaceConnectors: { completeSignIn: () => Effect.interrupt } });
		assert.strictEqual((await app.request("/oauth/mcp/callback?code=c&state=s5")).status, 500);
	});
});
