import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetStores } from "@/test/reset";
import { mockStreamingFetch, textTurn, toolTurn } from "@/test/mockClaude";
import { useGaps } from "@/stores/gaps";
import { useSettings } from "@/stores/settings";
import { useGitHubPermissions, GITHUB_PERMISSION_STORAGE } from "@/stores/githubPermissions";
import { buildCliBridgeTools, buildTools, runTool } from "@/lib/tools";
import { setApprover } from "@/lib/approval";
import { runAgentHeadless, runAgentTurn } from "@/lib/agentRun";
import { collectBackup, validateBackup } from "@/lib/backup";
import { teamFor } from "@/lib/pack";
import type { Agent } from "@/types/domain";

const httpFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/platform", () => ({
  isDesktop: () => true,
  invoke: async (command: string, args: unknown) => {
    if (command === "approval_token") return "approved";
    if (command === "http_fetch") return httpFetch(args);
    throw new Error("Unexpected command " + command);
  },
}));

const grant = { repository: "acme/notes", base: "main", token: "github_pat_test_secret", allowDrafts: true };
const proposal = { head: "fix/notes", title: "Improve notes", body: "Make notes clearer." };
let agent: Agent;
let headSha: string;

beforeEach(() => {
  resetStores();
  useSettings.setState({ apiKey: "test-key", runtime: "claude-code" });
  const gap = useGaps.getState().createGap({ name: "Repo", description: "" });
  agent = useGaps.getState().addAgent(gap.id, {
    name: "Reviewer",
    role: "PR assistant",
    execution: "restricted",
    skills: [{ id: "shell", name: "Computer", description: "", kind: "computer", enabled: true }],
    connectors: [{ id: "old", provider: "github", label: "Legacy", status: "connected", scopes: ["legacy-token"] }],
  });
  useGitHubPermissions.getState().setGrant(agent.id, grant);
  headSha = "b".repeat(40);
  httpFetch.mockReset().mockImplementation(async ({ url, method }) => {
    const result =
      method === "POST"
        ? { number: 42, draft: true, head: { sha: headSha } }
        : {
            ref: url.endsWith("/main") ? "refs/heads/main" : "refs/heads/fix/notes",
            object: { sha: url.endsWith("/main") ? "a".repeat(40) : headSha, type: "commit" },
          };
    return { status: 200, ok: true, body: JSON.stringify(result) };
  });
});

afterEach(() => setApprover(null));

describe("restricted GitHub assistants", () => {
  it("opens a draft through Claude's restricted tool list and keeps both credentials out of the model payload", async () => {
    const approver = vi.fn().mockResolvedValue("ok");
    setApprover(approver);
    const fetch = mockStreamingFetch([toolTurn("open_github_draft_pr", proposal), textTurn("Draft ready.")]);
    const injected = vi.fn();
    await runAgentTurn(
      { ...agent, runtime: "codex" },
      [{ id: "request", role: "user", content: "Open a draft PR for fix/notes", createdAt: 1 }],
      {
        onText: vi.fn(),
        extraTools: [{ def: { name: "run_shell", description: "", input_schema: { type: "object" } }, run: injected }],
      },
    );

    const request = JSON.parse(String(fetch.mock.calls[0][1]?.body));
    expect(request.tools.map((item: { name: string }) => item.name)).toEqual([
      "compare_github_branch",
      "open_github_draft_pr",
    ]);
    expect(JSON.stringify(fetch.mock.calls)).not.toMatch(/github_pat_test_secret|legacy-token/);
    expect(String(fetch.mock.calls[1][1]?.body)).toContain("https://github.com/acme/notes/pull/42");
    expect(injected).not.toHaveBeenCalled();
    expect(approver).toHaveBeenCalledWith(
      expect.objectContaining({ confirmLabel: "Open draft PR", body: expect.stringContaining(headSha) }),
    );
    const writes = httpFetch.mock.calls.map(([call]) => call).filter((call) => call.method !== "GET");
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      method: "POST",
      approval: "approved",
      url: "https://api.github.com/repos/acme/notes/pulls",
      followRedirects: false,
    });
    expect(JSON.parse(writes[0].body)).toEqual({ ...proposal, base: "main", draft: true });
  });

  it("blocks legacy tools, delegation, unattended work and crossing repository boundaries", async () => {
    const { executors } = buildTools(agent);
    const bypass = vi.fn();
    expect(buildCliBridgeTools(agent).defs).toHaveLength(0);
    expect(teamFor(useGaps.getState().findGap(agent.gapId)!, agent)).toEqual({});
    await expect(runAgentHeadless(agent, "open a draft")).rejects.toThrow(/needs a request/);
    for (const name of ["github_api", "run_shell", "http_request", "ask_teammate", "merge_github_pr", "constructor"]) {
      await expect(runTool(name, {}, { [name]: bypass }, { agent })).resolves.toMatch(/^Error/);
    }
    for (const input of [
      { ...proposal, head: "other:branch" },
      { ...proposal, head: "fix/%2e%2e" },
      { ...proposal, repository: "other/project" },
      { ...proposal, base: "release" },
    ]) {
      await expect(runTool("open_github_draft_pr", input, executors, { agent })).resolves.toMatch(/^Error/);
    }
    expect(httpFetch).not.toHaveBeenCalled();
    expect(bypass).not.toHaveBeenCalled();
  });

  it("has no tools without a grant, and never exposes draft creation to a read-only grant", () => {
    useGitHubPermissions.getState().setGrant(agent.id, null);
    expect(buildTools(agent).defs).toEqual([]);
    useGitHubPermissions.getState().setGrant(agent.id, { ...grant, allowDrafts: false });
    expect(Object.keys(buildTools(agent).executors)).toEqual(["compare_github_branch"]);
  });

  it.each(["denied", "revoked", "moved"])("does not write if approval was %s", async (caseName) => {
    setApprover(async () => {
      if (caseName === "revoked") useGitHubPermissions.getState().setGrant(agent.id, null);
      if (caseName === "moved") headSha = "c".repeat(40);
      return caseName === "denied" ? "denied" : "ok";
    });
    const { executors } = buildTools(agent);
    await expect(runTool("open_github_draft_pr", proposal, executors, { agent })).resolves.toMatch(/^Error/);
    expect(httpFetch.mock.calls.every(([call]) => call.method === "GET")).toBe(true);
  });

  it("keeps local grants out of backups and cannot import a grant from a hand-edited backup", () => {
    expect(collectBackup()[GITHUB_PERMISSION_STORAGE]).toBeUndefined();
    expect(validateBackup({ [GITHUB_PERMISSION_STORAGE]: JSON.stringify({ grants: { [agent.id]: grant } }) })).toEqual(
      {},
    );
  });
});
