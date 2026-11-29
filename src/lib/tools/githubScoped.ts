import { useGitHubPermissions, type GitHubGrant } from "@/stores/githubPermissions";
import { useGaps } from "@/stores/gaps";
import { channelKey } from "@/stores/channelRuntime";
import { approve } from "../approval";
import { httpFetch } from "../http";
import type { ClientTool, ToolContext, ToolInput } from "./types";

const REPOSITORY = /^[\w-]+\/[\w.-]+$/;
const SHA = /^[a-f\d]{40}$/i;
const TEXT_CONTROLS = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u;

export function validRepository(repository: string): boolean {
  return (
    repository.length <= 140 && REPOSITORY.test(repository) && !repository.endsWith("/.") && !repository.endsWith("/..")
  );
}

export function validBranch(branch: string): boolean {
  return (
    branch.length <= 160 &&
    /^[\w-][\w./-]*$/.test(branch) &&
    !branch.includes("..") &&
    !branch.startsWith("refs/") &&
    !SHA.test(branch) &&
    branch.split("/").every((part) => part && !part.startsWith(".") && !part.endsWith(".") && !part.endsWith(".lock"))
  );
}

type GitHubRoute =
  | { kind: "repository" }
  | { kind: "ref"; branch: string }
  | { kind: "compare"; head: string }
  | { kind: "draft"; head: string; title: string; body: string };

async function github(grant: GitHubGrant, route: GitHubRoute): Promise<unknown> {
  if (!validRepository(grant.repository) || !validBranch(grant.base) || !grant.token) {
    throw new Error("Configure the assistant’s GitHub permission first.");
  }
  const repo = grant.repository.split("/").map(encodeURIComponent).join("/");
  let path = `/repos/${repo}`;
  if (route.kind === "ref") {
    path += "/git/ref/heads/" + route.branch.split("/").map(encodeURIComponent).join("/");
  } else if (route.kind === "compare") {
    path += `/compare/${encodeURIComponent(grant.base)}...${encodeURIComponent(route.head)}`;
  } else if (route.kind === "draft") {
    path += "/pulls";
  }
  const result = await httpFetch({
    url: `https://api.github.com${path}`,
    followRedirects: false,
    method: route.kind === "draft" ? "POST" : "GET",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${grant.token}`,
      "Content-Type": "application/json",
      "User-Agent": "Forge",
    },
    ...(route.kind === "draft"
      ? {
          body: JSON.stringify({
            head: route.head,
            base: grant.base,
            title: route.title,
            body: route.body,
            draft: true,
          }),
        }
      : {}),
  });
  if (!result.ok) throw new Error(`GitHub returned HTTP ${result.status} for ${route.kind}.`);
  return JSON.parse(result.body) as unknown;
}

export async function validateGitHubGrant(grant: GitHubGrant): Promise<void> {
  const info = (await github(grant, { kind: "repository" })) as { full_name?: string };
  if (info?.full_name?.toLowerCase() !== grant.repository.toLowerCase())
    throw new Error("GitHub did not return the configured repository.");
  await branchCommit(grant, grant.base);
}

async function branchCommit(grant: GitHubGrant, branch: string): Promise<string> {
  const info = (await github(grant, { kind: "ref", branch })) as {
    ref?: string;
    object?: { sha?: string; type?: string };
  };
  const sha = info?.object?.sha;
  if (info?.ref !== `refs/heads/${branch}` || info?.object?.type !== "commit" || !sha || !SHA.test(sha)) {
    throw new Error("GitHub did not return the expected branch.");
  }
  return sha;
}

const headField = {
  type: "string",
  description: "Existing source branch name in the allowed repository, for example fix/search. No fork or URL.",
};

function authorized(agentId: string, ctx: ToolContext, grant: GitHubGrant, write = false): boolean {
  const saved = useGaps.getState().findAgent(agentId);
  if (
    ctx.agent.id !== agentId ||
    ctx.signal?.aborted ||
    !saved ||
    useGitHubPermissions.getState().grants[agentId] !== grant ||
    (write && !grant.allowDrafts)
  )
    return false;
  if (!ctx.headless && !ctx.channel) return true;
  const ref = ctx.channel;
  return (
    !!ctx.pairedRequest &&
    !!ref?.senderId &&
    [saved.agent, saved.gap].some((host) =>
      host.channels?.some(
        (channel) =>
          channelKey(host.id, channel.id) === ref.key &&
          channel.token === ref.token &&
          channel.owners?.some((owner) => owner.id === ref.senderId && owner.chatId === ref.chatId),
      ),
    )
  );
}

export function scopedGitHubTools(agentId: string): ClientTool[] {
  const grant = useGitHubPermissions.getState().grants[agentId];
  if (!grant) return [];
  const branchFrom = (input: ToolInput) =>
    typeof input.head === "string" && validBranch(input.head) && input.head !== grant.base ? input.head : null;
  const read: ClientTool = {
    def: {
      name: "compare_github_branch",
      description:
        "Read a summary of changes between an existing branch and the allowed base in the assigned repository.",
      input_schema: {
        type: "object",
        properties: { head: headField },
        required: ["head"],
        additionalProperties: false,
      },
    },
    run: async (input, ctx) => {
      if (!authorized(agentId, ctx, grant)) return "Error: GitHub access is unavailable or was revoked.";
      const head = branchFrom(input);
      if (!head || Object.keys(input).some((key) => key !== "head"))
        return "Error: Provide only an existing branch name in this repository.";
      const info = (await github(grant, { kind: "compare", head })) as {
        status?: string;
        ahead_by?: number;
        files?: { filename?: string; status?: string }[];
      };
      if (!authorized(agentId, ctx, grant)) return "Error: GitHub access was revoked.";
      return JSON.stringify({
        repository: grant.repository,
        base: grant.base,
        head,
        status: info.status,
        commitsAhead: info.ahead_by,
        files: info.files?.slice(0, 25).map((file) => ({ name: file.filename?.slice(0, 250), status: file.status })),
      });
    },
  };
  if (!grant.allowDrafts) return [read];

  let attempted = false;
  const open: ClientTool = {
    def: {
      name: "open_github_draft_pr",
      description:
        "Request approval to open one draft pull request from an existing branch. Wait for the tool result before reporting success.",
      input_schema: {
        type: "object",
        properties: { head: headField, title: { type: "string" }, body: { type: "string" } },
        required: ["head", "title", "body"],
        additionalProperties: false,
      },
    },
    run: async (input, ctx) => {
      if (!authorized(agentId, ctx, grant, true)) return "Error: Opening draft pull requests is not allowed.";
      const head = branchFrom(input);
      const title = typeof input.title === "string" ? input.title.trim() : "";
      const body = typeof input.body === "string" ? input.body.trim() : "";
      if (
        !head ||
        !title ||
        title.length > 160 ||
        TEXT_CONTROLS.test(title) ||
        body.length > 2400 ||
        TEXT_CONTROLS.test(body.replace(/[\n\t]/g, "")) ||
        Object.keys(input).some((key) => !["head", "title", "body"].includes(key))
      ) {
        return "Error: Provide only a source branch, a one-line title up to 160 characters, and a description up to 2,400 characters.";
      }
      if (attempted) return "Error: A draft pull request was already requested in this turn.";
      attempted = true;

      const commits = () => Promise.all([branchCommit(grant, head), branchCommit(grant, grant.base)]);
      const [source, base] = await commits();
      if (!authorized(agentId, ctx, grant, true)) return "Error: Opening draft pull requests is not allowed.";
      const approved = await approve({
        title: "Open this draft pull request?",
        body: `Repository: ${grant.repository}\nFrom: ${head} (${source})\nInto: ${grant.base} (${base})\n\nTitle: ${title}\n\nDescription:\n${body || "(empty)"}`,
        channel: ctx.channel,
        agentId,
        turn: ctx.turn,
        fresh: true,
        allowPairedChat: true,
        confirmLabel: "Open draft PR",
      });
      if (approved !== "ok")
        return `Error: The approval ${approved === "timeout" ? "expired" : "was denied"}. No pull request was opened.`;
      if (!authorized(agentId, ctx, grant, true)) return "Error: Permission changed or the request was stopped.";
      const [currentSource, currentBase] = await commits();
      if (currentSource !== source || currentBase !== base || !authorized(agentId, ctx, grant, true)) {
        return "Error: A branch or permission changed after approval. Ask the user to review a new request.";
      }

      try {
        const result = (await github(grant, { kind: "draft", head, title, body })) as {
          number?: number;
          head?: { sha?: string };
          draft?: boolean;
        };
        if (
          !Number.isSafeInteger(result?.number) ||
          typeof result.number !== "number" ||
          result.number < 1 ||
          result.draft !== true
        ) {
          return "Error: GitHub did not confirm the draft pull request. Check the repository before retrying.";
        }
        const url = `https://github.com/${grant.repository}/pull/${result.number}`;
        return `Draft pull request created: ${url}${result.head?.sha === source ? "" : "\nThe source branch moved while GitHub opened it. Review the current PR diff."}`;
      } catch {
        return "Error: GitHub did not confirm the draft pull request. Check the repository before retrying.";
      }
    },
  };
  return [read, open];
}
