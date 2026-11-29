import { create } from "zustand";
import { persist } from "zustand/middleware";
import { deferredStorage } from "@/lib/persistStorage";

export const GITHUB_PERMISSION_STORAGE = "forge.githubPermissions";

export interface GitHubGrant {
  repository: string;
  base: string;
  token: string;
  allowDrafts: boolean;
}

export const useGitHubPermissions = create<{
  grants: Record<string, GitHubGrant | null>;
  setGrant: (id: string, grant: GitHubGrant | null) => void;
}>()(
  persist(
    (set) => ({
      grants: {},
      setGrant: (id, grant) => set((state) => ({ grants: { ...state.grants, [id]: grant } })),
    }),
    { name: GITHUB_PERMISSION_STORAGE, storage: deferredStorage() },
  ),
);
