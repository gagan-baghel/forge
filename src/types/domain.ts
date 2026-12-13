/**
 * Forge domain model.
 *
 * The central concept is the **GAP — Global Agent Pack**: a self-contained,
 * shareable bundle of one or more agents together with the skills, knowledge,
 * connectors and configuration they need to run. A GAP is the unit you build,
 * install from the Marketplace, run, and publish.
 *
 * Everything here is plain serializable data — it persists locally (browser
 * storage on web, the Tauri store / filesystem on desktop) and round-trips to
 * a `.gap` file (a JSON document) for sharing.
 */

import type { ErrorKind } from "@/lib/runError";

export type ID = string;

/** Supported Claude models. Defaults to the latest, most capable Opus. */
export type ModelId = "claude-opus-5-5" | "claude-sonnet-5-5" | "claude-haiku-5-5" | "claude-fable-5-1";

/**
 * Everything the app needs to know about a model, in one place.
 *
 * One row per model, and the type system makes an incomplete row a compile
 * error — so `temperature` can never again be sent to a model that rejects it.
 *
 * Prices are USD per million tokens, per Anthropic list pricing.
 */
export interface ModelSpec {
  id: ModelId;
  label: string;
  blurb: string;
  price: { in: number; out: number };
  /** Whether temperature/top_p/top_k are accepted. Every current model rejects them. */
  sampling: boolean;
  /** Adaptive thinking + output_config.effort. Replaces the removed budget_tokens. */
  adaptiveThinking: boolean;
  /** Server-side web search tool version this model accepts. */
  webSearch: "web_search_20260209" | "web_search_20250305";
}

export const MODEL_SPECS: Record<ModelId, ModelSpec> = {
  "claude-opus-5-5": {
    id: "claude-opus-5-5",
    label: "Opus 5.5",
    blurb: "Most capable everyday model — deep reasoning & agentic work",
    price: { in: 4, out: 20 },
    sampling: false,
    adaptiveThinking: true,
    webSearch: "web_search_20260209",
  },
  "claude-sonnet-5-5": {
    id: "claude-sonnet-5-5",
    label: "Sonnet 5.5",
    blurb: "Balanced speed and quality",
    price: { in: 2, out: 10 },
    sampling: false,
    adaptiveThinking: true,
    webSearch: "web_search_20260209",
  },
  "claude-haiku-5-5": {
    id: "claude-haiku-5-5",
    label: "Haiku 5.5",
    blurb: "Fastest, lightest, cheapest",
    // Up to 100K prompt tokens; longer prompts bill at $0.50 / $2.50.
    price: { in: 0.1, out: 0.5 },
    sampling: false,
    adaptiveThinking: true,
    // The dynamic-filtering search variant is Opus/Sonnet only.
    webSearch: "web_search_20250305",
  },
  "claude-fable-5-1": {
    id: "claude-fable-5-1",
    label: "Fable 5.1",
    blurb: "Hardest, long-horizon work — needs usage credits",
    price: { in: 10, out: 50 },
    sampling: false,
    adaptiveThinking: true,
    webSearch: "web_search_20250305",
  },
};

/** Display order for pickers. Derived, so it can never drift from the specs. */
export const MODELS: ModelSpec[] = [
  MODEL_SPECS["claude-opus-5-5"],
  MODEL_SPECS["claude-sonnet-5-5"],
  MODEL_SPECS["claude-haiku-5-5"],
  MODEL_SPECS["claude-fable-5-1"],
];

/** Spec for a possibly-unknown id (a stale persisted model, say). */
export function modelSpec(id: string): ModelSpec | undefined {
  return MODEL_SPECS[id as ModelId];
}

/**
 * Model ids that shipped in earlier builds, mapped to their replacement.
 * Persisted agents and settings still carry the old strings, and a
 * stale id silently prices every run at $0 and leaves the model picker blank —
 * so each store migrates through this on rehydrate.
 */
export const MODEL_RENAMES: Record<string, ModelId> = {
  "claude-opus-4-8": "claude-opus-5-5",
  "claude-opus-5": "claude-opus-5-5",
  "claude-sonnet-4-6": "claude-sonnet-5-5",
  "claude-sonnet-5": "claude-sonnet-5-5",
  "claude-haiku-4-5-20251001": "claude-haiku-5-5",
  "claude-haiku-4-5": "claude-haiku-5-5",
  "claude-fable-5": "claude-fable-5-1",
};

/** Current id for a possibly-stale stored model id. */
export function currentModel<T extends string | undefined>(id: T): T | ModelId {
  return id && MODEL_RENAMES[id] ? MODEL_RENAMES[id] : id;
}

/**
 * Whether the agent works on its own. A paused agent still chats in the app
 * when you open it, but skips its schedules and tells your phone it's paused.
 */
export type AgentStatus = "active" | "paused";

/**
 * How an agent's turns are executed:
 *  - "api"         — direct BYOK calls to the Claude API (metered).
 *  - "claude-code" — the local Claude Code CLI, on your subscription (nothing metered).
 *  - "codex" — the local Codex CLI, using your ChatGPT allowance.
 */
export type RuntimeKind = "api" | "claude-code" | "codex";

/** A skill is a named capability the agent can invoke (a tool). */
export interface Skill {
  id: ID;
  name: string;
  description: string;
  /** Built-in handler key, or "custom" for prompt-only skills. */
  kind: "web_search" | "code" | "files" | "http" | "memory" | "schedules" | "computer" | "custom";
  enabled: boolean;
}

/** A knowledge document attached to an agent for retrieval. */
export interface KnowledgeDoc {
  id: ID;
  title: string;
  /** Raw text content; chunked + matched at query time for lightweight RAG. */
  content: string;
  source?: string;
  bytes: number;
  addedAt: number;
}

/** An external connector (OAuth / API integration). */
export interface Connector {
  id: ID;
  provider: "slack" | "github" | "gmail" | "notion" | "linear" | "google_drive" | "custom";
  label: string;
  status: "connected" | "disconnected";
  scopes?: string[];
}

/**
 * An MCP server a GAP mounts for its agents. On the Claude Code runtime the
 * config is handed to the CLI (`--mcp-config`), which spawns/connects and
 * exposes the server's tools to every agent in the pack.
 */
export interface McpServer {
  id: ID;
  name: string;
  transport: "stdio" | "http";
  /** stdio: executable + args, spawned locally. */
  command?: string;
  args?: string[];
  /** http: remote MCP endpoint. */
  url?: string;
  /** Extra environment for the spawned server (stdio only). */
  env?: Record<string, string>;
  enabled: boolean;
}

/**
 * Someone allowed to talk to an agent through a channel. Pairing adds one:
 * they send `/pair <code>` from their phone with the code Forge shows. Nobody
 * else's messages ever reach the agent.
 */
export interface ChannelOwner {
  /** Provider user id (Telegram `from.id`, Discord `author.id`). */
  id: string;
  name: string;
  /** Chat they paired from — where approvals and routine results go. */
  chatId: string;
  pairedAt: number;
}

/** A messaging channel that fronts an agent (Telegram, Discord, …). */
export interface Channel {
  id: ID;
  kind: "telegram" | "discord" | "slack" | "web";
  label: string;
  status: "active" | "inactive";
  /** Provider token; stored locally only, never exported. */
  token?: string;
  config?: Record<string, string>;
  /** Paired people. Empty = nobody can use the bot yet. */
  owners?: ChannelOwner[];
  /**
   * Remote control: the agent may act on this machine for a paired owner,
   * with each action approved from their phone (Approve / Allow 15 min / Deny).
   */
  remoteControl?: boolean;
}

export interface Agent {
  id: ID;
  gapId: ID;
  name: string;
  /** One-line role, e.g. "Research assistant". */
  role: string;
  emoji: string;
  systemPrompt: string;
  model: ModelId;
  /** Per-agent runtime override; falls back to the global default when unset. */
  runtime?: RuntimeKind;
  /** Only explicitly granted capabilities may execute. */
  execution?: "restricted";
  /**
   * Hold facts the agent saves for your OK before they count. Memories you
   * write yourself are kept as-is.
   */
  reviewMemory?: boolean;
  temperature: number;
  maxTokens: number;
  status: AgentStatus;
  skills: Skill[];
  knowledge: KnowledgeDoc[];
  connectors: Connector[];
  channels: Channel[];
  createdAt: number;
  updatedAt: number;
}

export type GapSource = "local" | "marketplace" | "imported";

export interface Gap {
  id: ID;
  slug: string;
  name: string;
  description: string;
  emoji: string;
  author: string;
  version: string;
  tags: string[];
  color: string;
  source: GapSource;
  installed: boolean;
  agents: Agent[];
  /** Documents every agent in the pack reads, on top of its own. */
  knowledge?: KnowledgeDoc[];
  /**
   * Phone bots for the whole pack: a message goes to the pack chat, so the
   * right agent answers and `@Name` picks one. Agents can have their own too.
   */
  channels?: Channel[];
  /** MCP servers mounted for this pack's agents (Claude Code runtime). */
  mcpServers?: McpServer[];
  /** Environment variables injected into pack runs and MCP servers. */
  env?: Record<string, string>;
  createdAt: number;
  updatedAt: number;
}

/** A marketplace listing (a publishable GAP plus discovery metadata). */
export interface MarketplaceListing {
  gap: Omit<Gap, "installed" | "source">;
  featured: boolean;
  installs: number;
  rating: number;
  category: string;
}

/* ----------------------------- Chat ----------------------------------- */

export type Role = "user" | "assistant" | "system";

export interface ToolCall {
  recordId?: string;
  id: ID;
  name: string;
  input?: unknown;
  output?: string;
  status: "running" | "done" | "error";
}

export interface ChatMessage {
  recordId?: string;
  id: ID;
  role: Role;
  content: string;
  createdAt: number;
  /** Token + cost accounting, populated for assistant turns. */
  usage?: { inputTokens: number; outputTokens: number; costUsd: number };
  /** Tool invocations made while producing an assistant turn. */
  toolCalls?: ToolCall[];
  /** Streaming flag for the in-flight assistant message. */
  pending?: boolean;
  error?: string;
  /** Which agent wrote an assistant turn. Pack chats have several; unset = the conversation's agent. */
  agentId?: ID;
}

/** Where a conversation came from, when it wasn't the in-app chat. */
export interface ConversationOrigin {
  kind: "telegram" | "discord";
  /** `${channelKey}:${chatId}` — one running thread per phone chat. */
  key: string;
  from: string;
}

export interface Conversation {
  id: ID;
  /** The agent this chat is with. Empty for a pack chat. */
  agentId: ID;
  /** Set for a pack chat: the whole pack is the other side, and replies come from its agents. */
  gapId?: ID;
  /** Pack chats: one Claude Code session per agent, since a session can't be shared. */
  ccSessions?: Record<ID, string>;
  origin?: ConversationOrigin;
  title: string;
  messages: ChatMessage[];
  /** Claude Code session id, set after the first CLI turn so we can --resume. */
  ccSessionId?: string;
  createdAt: number;
  updatedAt: number;
}

/* ----------------------------- Runs ----------------------------------- */

export type RunStatus = "running" | "success" | "error" | "cancelled";

export interface Run {
  id: ID;
  gapId: ID;
  agentId: ID;
  agentName: string;
  status: RunStatus;
  trigger: "chat" | "channel" | "schedule" | "manual";
  startedAt: number;
  endedAt?: number;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  /** Which model and runtime actually served this run. */
  model?: ModelId;
  runtime?: RuntimeKind;
  /** Set on failures, so the error mix is countable rather than free text. */
  errorKind?: ErrorKind;
  /**
   * One message in a pack chat: every run it caused (the agent that answered
   * and any teammate it asked) shares this id, and Activity shows them as one
   * pack entry. Unset for an agent run on its own.
   */
  group?: string;
  summary?: string;
  /** Local result of a scheduled run, available in Activity. */
  routineOutput?: string;
}

/* ----------------------------- Schedules ------------------------------ */

export interface Routine {
  id: ID;
  agentId: ID;
  agentName: string;
  name: string;
  /** Human cron expression. */
  cron: string;
  prompt: string;
  enabled: boolean;
  lastRunAt?: number;
  nextRunAt?: number;
  lastFailure?: ErrorKind;
  missedAt?: number;
}

/* ----------------------------- Settings ------------------------------- */

export type ThemeName = "dusk" | "paper" | "system";

export interface Settings {
  apiKey: string;
  /**
   * Long-lived Claude Code OAuth token from the in-app sign-in
   * (`claude setup-token`). Injected as CLAUDE_CODE_OAUTH_TOKEN on every CLI
   * run so the app works even when the CLI's own keychain session is stale.
   * Stored locally only.
   */
  ccToken: string;
  defaultModel: ModelId;
  /** Default runtime for agents that don't override it. */
  runtime: RuntimeKind;
  theme: ThemeName;
  userName: string;
  onboarded: boolean;
  /** Keep the Mac awake while a remote-control bot is live. */
  keepAwake: boolean;
  /** Price overrides per model, USD per million tokens [in, out]. */
  priceOverrides: Record<string, { in: number; out: number }>;
}
