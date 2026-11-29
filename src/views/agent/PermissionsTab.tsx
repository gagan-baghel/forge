import { useState } from "react";
import { useGitHubPermissions } from "@/stores/githubPermissions";
import { validBranch, validRepository, validateGitHubGrant } from "@/lib/tools/githubScoped";
import { errorMessage } from "@/lib/runError";
import { isDesktop } from "@/lib/platform";
import { useGaps } from "@/stores/gaps";
import { isRestricted } from "@/lib/agentPermissions";
import { Badge, Button, Card, CardHeader, Field } from "@/components/ui";
import type { Agent } from "@/types/domain";

export function PermissionsTab({ agent }: { agent: Agent }) {
  const grant = useGitHubPermissions((state) => state.grants[agent.id]);
  const [repository, setRepository] = useState(grant?.repository ?? "");
  const [base, setBase] = useState(grant?.base ?? "main");
  const [token, setToken] = useState("");
  const [allowDrafts, setAllowDrafts] = useState(grant?.allowDrafts ?? false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  return (
    <Card>
      <CardHeader
        title="GitHub permissions"
        hint="Give this assistant access to one repository. GitHub access starts off."
        action={<Badge tone={grant ? "brand" : "neutral"}>{grant ? "Connected" : "No access"}</Badge>}
      />
      <form
        className="space-y-4"
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy) return;
          const next = {
            repository: repository.trim(),
            base: base.trim(),
            token:
              token.trim() || (grant?.repository.toLowerCase() === repository.trim().toLowerCase() ? grant.token : ""),
            allowDrafts,
          };
          setMessage("");
          setError("");
          if (!validRepository(next.repository) || !validBranch(next.base) || !next.token.startsWith("github_pat_")) {
            setError("Enter owner/repository, a base branch, and a fine-grained GitHub token for this repository.");
            return;
          }
          if (!isDesktop()) {
            setError("Open the Forge desktop app to connect your GitHub token.");
            return;
          }
          setBusy(true);
          try {
            await validateGitHubGrant(next);
            if (!isRestricted(useGaps.getState().findAgent(agent.id)?.agent)) return;
            useGitHubPermissions.getState().setGrant(agent.id, next);
            setToken("");
            setMessage("GitHub permissions saved.");
          } catch (error) {
            setError(errorMessage(error));
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Repository">
            <input
              className="input"
              placeholder="owner/repository"
              value={repository}
              onChange={(event) => setRepository(event.target.value)}
            />
          </Field>
          <Field label="Allowed base branch">
            <input className="input" value={base} onChange={(event) => setBase(event.target.value)} />
          </Field>
        </div>
        <Field label="Permission level">
          <select
            className="input"
            value={allowDrafts ? "draft" : "read"}
            onChange={(event) => setAllowDrafts(event.target.value === "draft")}
          >
            <option value="read">Inspect branch changes</option>
            <option value="draft">Inspect changes and request draft PRs</option>
          </select>
        </Field>
        <Field
          label="Fine-grained GitHub token"
          hint="Choose this repository in GitHub. Give Contents read access and add Pull requests write access only for draft PRs."
        >
          <input
            className="input"
            type="password"
            autoComplete="off"
            value={token}
            placeholder={grant ? "Leave blank to keep the saved token" : "github_pat_…"}
            onChange={(event) => setToken(event.target.value)}
          />
        </Field>
        <p className="text-xs text-ink-3">
          Every draft PR requires approval. This assistant can use the Claude API and the GitHub actions listed above.
        </p>
        {message && (
          <p role="status" className="text-sm text-success">
            {message}
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          {grant && (
            <Button
              type="button"
              disabled={busy}
              onClick={() => {
                useGitHubPermissions.getState().setGrant(agent.id, null);
                setToken("");
                setMessage("GitHub access revoked.");
              }}
            >
              Revoke access
            </Button>
          )}
          <Button variant="primary" type="submit" disabled={busy}>
            {busy ? "Checking GitHub…" : "Save permissions"}
          </Button>
        </div>
      </form>
    </Card>
  );
}
