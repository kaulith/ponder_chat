import { beforeEach, describe, expect, it, vi } from "vitest";
import { CONNECTOR_CALL, CONNECTOR_SEARCH, CONNECTOR_SKILL } from "../../shared/connectors";
import { brandName } from "../brand";
import type { Connector, ConnectorTool } from "./api";

const toastSuccess = vi.fn<(...args: unknown[]) => void>();
const findToolMock = vi.fn<(...args: unknown[]) => unknown>();
const findSkillMock = vi.fn<(...args: unknown[]) => unknown>();
const changeConnectorMock = vi.fn<(...args: unknown[]) => unknown>();
const findWorkspaceToolMock = vi.fn<(...args: unknown[]) => unknown>();
const changeWorkspaceConnectorSettingsMock = vi.fn<(...args: unknown[]) => unknown>();

vi.mock("frappe-ui-ai-elements", () => ({
	getToolIcon: (name: string) => `icon-${name}`,
}));

vi.mock("../toasts", () => ({
	toast: { success: (...args: unknown[]) => toastSuccess(...args) },
}));

vi.mock("./api", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./api")>();
	return {
		...actual,
		findTool: (...args: unknown[]) => findToolMock(...args),
		findSkill: (...args: unknown[]) => findSkillMock(...args),
		changeConnector: (...args: unknown[]) => changeConnectorMock(...args),
	};
});

vi.mock("../workspaces/connectors", () => ({
	findWorkspaceTool: (...args: unknown[]) => findWorkspaceToolMock(...args),
	changeWorkspaceConnectorSettings: (...args: unknown[]) => changeWorkspaceConnectorSettingsMock(...args),
}));

import { connectorLabel } from "./labels";

function makeTool(overrides: Partial<ConnectorTool> = {}): ConnectorTool {
	return {
		name: "create_issue",
		title: "Create issue",
		description: null,
		readOnly: false,
		rule: "ask",
		modelName: "linear__create_issue",
		...overrides,
	};
}

function makeConnector(overrides: Partial<Connector> = {}): Connector {
	return {
		id: "c1",
		name: "Linear",
		url: "https://mcp.linear.app",
		host: "mcp.linear.app",
		icon: null,
		transport: "http",
		auth: "oauth",
		status: "connected",
		enabled: true,
		headerNames: [],
		oauthClientId: null,
		serverName: null,
		lastError: null,
		toolsCheckedAt: null,
		lastUsedAt: null,
		createdAt: "2026-01-01T00:00:00Z",
		tools: [],
		skills: [],
		...overrides,
	};
}

beforeEach(() => {
	toastSuccess.mockReset();
	findToolMock.mockReset();
	findSkillMock.mockReset();
	changeConnectorMock.mockReset();
	findWorkspaceToolMock.mockReset();
	changeWorkspaceConnectorSettingsMock.mockReset();
});

describe("web/connectors/labels", () => {
	it("labels connector_search calls for running and completed states with and without query", () => {
		const streaming = connectorLabel(CONNECTOR_SEARCH, {
			type: `tool-${CONNECTOR_SEARCH}`,
			toolCallId: "tc1",
			state: "input-streaming",
			input: { query: "  issues " },
		});
		expect(streaming).toMatchObject({ action: "read" });
		expect(streaming?.title).toContain("issues");

		const blank = connectorLabel(CONNECTOR_SEARCH, {
			type: `tool-${CONNECTOR_SEARCH}`,
			toolCallId: "tc2",
			state: "input-available",
			input: { query: "   " },
		});
		expect(blank).toMatchObject({ action: "read" });
		expect(blank?.title).not.toContain("“");

		const doneWithQuery = connectorLabel(CONNECTOR_SEARCH, {
			type: `tool-${CONNECTOR_SEARCH}`,
			toolCallId: "tc3",
			state: "output-available",
			input: { query: "billing" },
			output: {},
		});
		expect(doneWithQuery).toMatchObject({ action: "read" });
		expect(doneWithQuery?.title).toContain("billing");
		expect(doneWithQuery?.title).not.toBe(streaming?.title);

		const doneEmpty = connectorLabel(CONNECTOR_SEARCH, {
			type: `tool-${CONNECTOR_SEARCH}`,
			toolCallId: "tc4",
			state: "output-available",
			input: {},
			output: {},
		});
		expect(doneEmpty).toMatchObject({ action: "read" });
		expect(doneEmpty?.title).not.toBe(blank?.title);
	});

	it("labels connector_call for known tools, streaming unknown tools, and alwaysAllow callback", async () => {
		const connector = makeConnector();
		const writeTool = makeTool({ name: "create_issue", title: "Create issue", readOnly: false });
		findToolMock.mockReturnValue({ connector, tool: writeTool });

		const label = connectorLabel(CONNECTOR_CALL, {
			type: `tool-${CONNECTOR_CALL}`,
			toolCallId: "tc5",
			state: "input-available",
			input: { tool: "linear__create_issue", input: { title: "Bug" } },
		});
		expect(label).toMatchObject({
			title: "Linear · Create issue",
			action: "write",
			input: { title: "Bug" },
		});
		expect(label?.question).toContain(brandName.value);
		expect(label?.question).toContain("Linear");
		expect(label?.question).toContain("Create issue");

		changeConnectorMock.mockResolvedValueOnce(connector);
		await label?.alwaysAllow?.();
		expect(changeConnectorMock).toHaveBeenCalledWith("c1", { rules: { create_issue: "allow" } });
		expect(toastSuccess).toHaveBeenCalledTimes(1);
		expect(toastSuccess.mock.calls[0]?.[0]).toContain(brandName.value);
		expect(toastSuccess.mock.calls[0]?.[0]).toContain("Linear");

		// Missing inner input defaults to {}
		const noInner = connectorLabel(CONNECTOR_CALL, {
			type: `tool-${CONNECTOR_CALL}`,
			toolCallId: "tc6",
			state: "input-streaming",
			input: { tool: "linear__create_issue" },
		});
		expect(noInner?.input).toEqual({});

		// Unknown or partial tool name while streaming
		findToolMock.mockReturnValue(undefined);
		expect(
			connectorLabel(CONNECTOR_CALL, {
				type: `tool-${CONNECTOR_CALL}`,
				toolCallId: "tc7",
				state: "input-streaming",
				input: { tool: "lin" },
			})?.title,
		).toBeTruthy();
		expect(
			connectorLabel(CONNECTOR_CALL, {
				type: `tool-${CONNECTOR_CALL}`,
				toolCallId: "tc8",
				state: "input-streaming",
				input: {},
			})?.title,
		).toBeTruthy();
	});

	it("labels legacy direct tool calls and marks readOnly tools as read", () => {
		const connector = makeConnector({ name: "Stripe" });
		const readTool = makeTool({ name: "list_invoices", title: null, readOnly: true, modelName: "stripe__list_invoices" });
		findToolMock.mockReturnValueOnce({ connector, tool: readTool });

		const label = connectorLabel("stripe__list_invoices", undefined);
		expect(label).toMatchObject({
			title: "Stripe · List invoices",
			action: "read",
		});
		expect(label?.question).toContain(brandName.value);
		expect(label?.question).toContain("Stripe");

		findToolMock.mockReturnValueOnce(undefined);
		expect(connectorLabel("unknown_tool", undefined)).toBeUndefined();
	});

	it("labels workspace connector tools when workspaceId is provided and saves Always allow to the workspace endpoint", async () => {
		const wsConnector = { id: "wc-1", name: "Engineering Linear" };
		const writeTool = makeTool({ name: "create_issue", title: "Create issue", readOnly: false, modelName: "engineering_linear__create_issue" });
		findWorkspaceToolMock.mockReturnValueOnce({ connector: wsConnector, tool: writeTool });

		const label = connectorLabel(
			CONNECTOR_CALL,
			{
				type: `tool-${CONNECTOR_CALL}`,
				toolCallId: "tc-ws-1",
				state: "input-available",
				input: { tool: "engineering_linear__create_issue", input: { title: "Fix" } },
			},
			"ws-1",
		);
		expect(label).toMatchObject({
			title: "Engineering Linear · Create issue",
			action: "write",
			input: { title: "Fix" },
		});
		expect(label?.question).toContain(brandName.value);
		expect(label?.question).toContain("Engineering Linear");

		changeWorkspaceConnectorSettingsMock.mockResolvedValueOnce(wsConnector);
		await label?.alwaysAllow?.();
		expect(changeWorkspaceConnectorSettingsMock).toHaveBeenCalledWith("ws-1", "wc-1", { rules: { create_issue: "allow" } });
		expect(toastSuccess).toHaveBeenCalledTimes(1);
		expect(toastSuccess.mock.calls[0]?.[0]).toContain(brandName.value);
		expect(toastSuccess.mock.calls[0]?.[0]).toContain("Engineering Linear");
	});

	it("labels connector_skill calls for skills and supporting files", () => {
		const connector = makeConnector({ name: "Sketch" });
		findSkillMock.mockReturnValue({
			connector,
			skill: { name: "design", description: "UI rules", uri: "skill://design/SKILL.md", files: ["references/lists.md"], modelName: "sketch/design" },
		});
		const loading = connectorLabel(CONNECTOR_SKILL, {
			type: `tool-${CONNECTOR_SKILL}`,
			toolCallId: "ts1",
			state: "input-available",
			input: { skill: "sketch/design" },
		});
		expect(loading).toMatchObject({ action: "read" });
		expect(loading?.title).toContain("Sketch · design");

		const readFile = connectorLabel(CONNECTOR_SKILL, {
			type: `tool-${CONNECTOR_SKILL}`,
			toolCallId: "ts2",
			state: "output-available",
			input: { skill: "sketch/design", file: "references/lists.md" },
			output: "ok",
		});
		expect(readFile).toMatchObject({ action: "read" });
		expect(readFile?.title).toContain("Sketch · design/references/lists.md");
	});
});
