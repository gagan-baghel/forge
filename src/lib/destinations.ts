import type { Gap, Conversation } from "@/types/domain";

/** Open a team as one conversation; its packaging stays behind Customize. */
export function chatPath(gap: Gap): string {
  return gap.agents.length === 1
    ? `/agents/${gap.agents[0].id}`
    : gap.agents.length
      ? `/agents/pack/${gap.id}`
      : `/gaps/${gap.id}`;
}

export function conversationPath(conversation: Conversation): string {
  const owner = conversation.gapId ? `/agents/pack/${conversation.gapId}` : `/agents/${conversation.agentId}`;
  return `${owner}?chat=${encodeURIComponent(conversation.id)}`;
}
