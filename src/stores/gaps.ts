import { create } from "zustand";
import { persist } from "zustand/middleware";
import { deferredStorage } from "@/lib/persistStorage";
import { nanoid } from "nanoid";
import { currentModel } from "@/types/domain";
import type { Agent, Connector, Channel, Gap, KnowledgeDoc, MarketplaceListing, Skill } from "@/types/domain";
import { starterGaps } from "@/lib/seed";
import { stripSecrets } from "@/lib/gapfile";
import { slugify } from "@/lib/format";

const now = () => Date.now();

interface GapStore {
  gaps: Gap[];
  seeded: boolean;

  // GAP lifecycle
  createGap: (input: { name: string; description: string; emoji?: string; color?: string; tags?: string[] }) => Gap;
  updateGap: (id: string, patch: Partial<Gap>) => void;
  deleteGap: (id: string) => void;
  installListing: (listing: MarketplaceListing) => Gap;
  importGap: (gap: Gap) => Gap;

  // Agent lifecycle
  addAgent: (gapId: string, input: Partial<Agent> & { name: string; role: string }) => Agent;
  updateAgent: (agentId: string, patch: Partial<Agent>) => void;
  deleteAgent: (agentId: string) => void;

  // Nested editors
  addSkill: (agentId: string, skill: Omit<Skill, "id">) => void;
  toggleSkill: (agentId: string, skillId: string) => void;
  removeSkill: (agentId: string, skillId: string) => void;
  addKnowledge: (agentId: string, doc: Omit<KnowledgeDoc, "id" | "addedAt">) => void;
  removeKnowledge: (agentId: string, docId: string) => void;
  /** Pack documents: read by every agent in the pack. */
  addPackKnowledge: (gapId: string, doc: Omit<KnowledgeDoc, "id" | "addedAt">) => void;
  removePackKnowledge: (gapId: string, docId: string) => void;
  addConnector: (agentId: string, connector: Omit<Connector, "id">) => void;
  removeConnector: (agentId: string, connectorId: string) => void;
  /** A phone bot on an agent or a pack (`hostId` is either's id). */
  upsertChannel: (hostId: string, channel: Channel) => void;
  removeChannel: (hostId: string, channelId: string) => void;

  // Selectors
  findGap: (id: string) => Gap | undefined;
  findAgent: (id: string) => { gap: Gap; agent: Agent } | undefined;
  allAgents: () => Agent[];
}

function touch<T extends { updatedAt: number }>(o: T): T {
  return { ...o, updatedAt: now() };
}

export const useGaps = create<GapStore>()(
  persist(
    (set, get) => ({
      gaps: [],
      seeded: false,

      createGap: (input) => {
        const id = nanoid(10);
        const gap: Gap = {
          id,
          slug: slugify(input.name) || id,
          name: input.name,
          description: input.description,
          emoji: input.emoji ?? "📦",
          color: input.color ?? "#D9703A",
          tags: input.tags ?? [],
          author: "you",
          version: "1.0.0",
          source: "local",
          installed: true,
          agents: [],
          createdAt: now(),
          updatedAt: now(),
        };
        set((s) => ({ gaps: [gap, ...s.gaps] }));
        return gap;
      },

      updateGap: (id, patch) =>
        set((s) => ({ gaps: s.gaps.map((g) => (g.id === id ? touch({ ...g, ...patch }) : g)) })),

      deleteGap: (id) => set((s) => ({ gaps: s.gaps.filter((g) => g.id !== id) })),

      installListing: (listing) => {
        // Listings published before they were scrubbed can still hold a bot
        // token; installing must never start a second copy of someone's bot.
        const base = stripSecrets(listing.gap as unknown as Gap);
        const id = nanoid(10);
        const gap: Gap = {
          ...base,
          mcpServers: base.mcpServers?.map((s) => ({ ...s, enabled: false })),
          id,
          source: "marketplace",
          installed: true,
          createdAt: now(),
          updatedAt: now(),
          agents: base.agents.map((a) => ({ ...a, id: nanoid(10), gapId: id })),
        };
        set((s) => ({ gaps: [gap, ...s.gaps] }));
        return gap;
      },

      importGap: (raw) => {
        // A pack is someone else's file. A hand-made one can carry a bot token
        // with remote control on and its author as the paired owner (their
        // phone then approves actions on this Mac), or MCP commands that run on
        // the next agent turn. Scrub it as export does, and import every MCP
        // server switched off until the user has looked at it.
        const incoming = stripSecrets(raw);
        const id = nanoid(10);
        const gap: Gap = {
          ...incoming,
          id,
          source: "imported",
          installed: true,
          updatedAt: now(),
          mcpServers: incoming.mcpServers?.map((s) => ({ ...s, enabled: false })),
          agents: incoming.agents.map((a) => ({ ...a, id: nanoid(10), gapId: id })),
        };
        set((s) => ({ gaps: [gap, ...s.gaps] }));
        return gap;
      },

      addAgent: (gapId, input) => {
        const agent: Agent = {
          id: nanoid(10),
          gapId,
          name: input.name,
          role: input.role,
          emoji: input.emoji ?? "🤖",
          systemPrompt: input.systemPrompt ?? "You are a helpful assistant.",
          model: input.model ?? "claude-opus-5-5",
          ...(input.execution === "restricted" ? { execution: "restricted" as const } : {}),
          runtime: input.runtime,
          reviewMemory: input.reviewMemory,
          temperature: input.temperature ?? 0.7,
          maxTokens: input.maxTokens ?? 2048,
          status: input.status ?? "active",
          skills: input.skills ?? [],
          knowledge: input.knowledge ?? [],
          connectors: input.connectors ?? [],
          channels: input.channels ?? [],
          createdAt: now(),
          updatedAt: now(),
        };
        set((s) => ({
          gaps: s.gaps.map((g) => (g.id === gapId ? touch({ ...g, agents: [...g.agents, agent] }) : g)),
        }));
        return agent;
      },

      updateAgent: (agentId, patch) =>
        set((s) => ({
          gaps: s.gaps.map((g) => ({
            ...g,
            agents: g.agents.map((a) => (a.id === agentId ? touch({ ...a, ...patch }) : a)),
          })),
        })),

      deleteAgent: (agentId) =>
        set((s) => ({
          gaps: s.gaps.map((g) => ({ ...g, agents: g.agents.filter((a) => a.id !== agentId) })),
        })),

      addSkill: (agentId, skill) =>
        get().updateAgent(agentId, {
          skills: [...(get().findAgent(agentId)?.agent.skills ?? []), { ...skill, id: nanoid(8) }],
        }),
      toggleSkill: (agentId, skillId) => {
        const a = get().findAgent(agentId)?.agent;
        if (!a) return;
        get().updateAgent(agentId, {
          skills: a.skills.map((s) => (s.id === skillId ? { ...s, enabled: !s.enabled } : s)),
        });
      },
      removeSkill: (agentId, skillId) => {
        const a = get().findAgent(agentId)?.agent;
        if (!a) return;
        get().updateAgent(agentId, { skills: a.skills.filter((s) => s.id !== skillId) });
      },

      addKnowledge: (agentId, doc) => {
        const a = get().findAgent(agentId)?.agent;
        if (!a) return;
        get().updateAgent(agentId, {
          knowledge: [...a.knowledge, { ...doc, id: nanoid(8), addedAt: now() }],
        });
      },
      removeKnowledge: (agentId, docId) => {
        const a = get().findAgent(agentId)?.agent;
        if (!a) return;
        get().updateAgent(agentId, { knowledge: a.knowledge.filter((d) => d.id !== docId) });
      },

      addPackKnowledge: (gapId, doc) => {
        const g = get().findGap(gapId);
        if (!g) return;
        get().updateGap(gapId, { knowledge: [...(g.knowledge ?? []), { ...doc, id: nanoid(8), addedAt: now() }] });
      },
      removePackKnowledge: (gapId, docId) => {
        const g = get().findGap(gapId);
        if (!g) return;
        get().updateGap(gapId, { knowledge: (g.knowledge ?? []).filter((d) => d.id !== docId) });
      },

      addConnector: (agentId, connector) => {
        const a = get().findAgent(agentId)?.agent;
        if (!a) return;
        get().updateAgent(agentId, { connectors: [...a.connectors, { ...connector, id: nanoid(8) }] });
      },
      removeConnector: (agentId, connectorId) => {
        const a = get().findAgent(agentId)?.agent;
        if (!a) return;
        get().updateAgent(agentId, { connectors: a.connectors.filter((c) => c.id !== connectorId) });
      },

      upsertChannel: (hostId, channel) => {
        const put = (list: Channel[]) =>
          list.some((c) => c.id === channel.id)
            ? list.map((c) => (c.id === channel.id ? channel : c))
            : [...list, channel];
        const a = get().findAgent(hostId)?.agent;
        if (a) return get().updateAgent(hostId, { channels: put(a.channels) });
        const g = get().findGap(hostId);
        if (g) get().updateGap(hostId, { channels: put(g.channels ?? []) });
      },
      removeChannel: (hostId, channelId) => {
        const a = get().findAgent(hostId)?.agent;
        if (a) return get().updateAgent(hostId, { channels: a.channels.filter((c) => c.id !== channelId) });
        const g = get().findGap(hostId);
        if (g) get().updateGap(hostId, { channels: (g.channels ?? []).filter((c) => c.id !== channelId) });
      },

      findGap: (id) => get().gaps.find((g) => g.id === id),
      findAgent: (id) => {
        for (const gap of get().gaps) {
          const agent = gap.agents.find((a) => a.id === id);
          if (agent) return { gap, agent };
        }
        return undefined;
      },
      allAgents: () => get().gaps.flatMap((g) => g.agents),
    }),
    {
      name: "forge.gaps",
      storage: deferredStorage(),
      version: 2,
      // Retired model ids move to their successors; the old draft/ready/live
      // labels, which nothing acted on, collapse into "active".
      migrate: (persisted) => {
        const state = persisted as { gaps?: Partial<Gap>[] } | undefined;
        return {
          ...state,
          gaps: (state?.gaps ?? []).map((g) => ({
            ...g,
            agents: (g.agents ?? []).map((a) => ({
              ...a,
              model: currentModel(a.model),
              status: a.status === "paused" ? "paused" : "active",
            })),
          })),
        } as unknown as GapStore;
      },
      onRehydrateStorage: () => (state) => {
        // First run: install starter GAPs once.
        if (state && !state.seeded && state.gaps.length === 0) {
          state.gaps = starterGaps();
          state.seeded = true;
        }
      },
    },
  ),
);
