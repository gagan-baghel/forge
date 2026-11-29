import { useGitHubPermissions } from "@/stores/githubPermissions";
import type { Agent, RuntimeKind } from "@/types/domain";

export function isRestricted(agent?: Pick<Agent, "id" | "execution">): boolean {
  return (
    !!agent &&
    (agent.execution === "restricted" ||
      Object.prototype.hasOwnProperty.call(useGitHubPermissions.getState().grants, agent.id))
  );
}

export function runtimeFor(
  agent: Pick<Agent, "id" | "execution" | "runtime"> | undefined,
  fallback: RuntimeKind,
): RuntimeKind {
  return isRestricted(agent) ? "api" : (agent?.runtime ?? fallback);
}
