/**
 * Backup marshalling for Settings → Data & backup.
 *
 * Split out from the view so the one rule that matters can be tested: an
 * exported file must never contain credentials, and restoring one must not
 * clobber the credentials already on the device.
 *
 * Credentials live inside the settings blob, so stripping them means reaching
 * into that one entry rather than skipping a whole key.
 */

import type { Gap } from "@/types/domain";
import { stripSecrets as stripGapSecrets } from "./gapfile";
import { normalizeGap } from "./gapSchema";
import { discardPendingWrites, flushPendingWrites, pendingWriteSnapshot } from "./persistStorage";
import { InvalidPayload } from "./validate";
import { GITHUB_PERMISSION_STORAGE } from "@/stores/githubPermissions";

/** A persisted channel or connector, as raw JSON: only its id is relied on. */
type Stored = { id: string } & Record<string, unknown>;

export const BACKUP_MAGIC = "forge.backup/v1";

const SETTINGS_KEY = "forge.settings";
const GAPS_KEY = "forge.gaps";
const PUBLISHED_KEY = "forge.published";
/** Fields that must never leave the device inside a backup file. */
const SECRET_FIELDS = ["apiKey", "ccToken"] as const;

const isForgeKey = (k: string) => k.startsWith("forge.");

/**
 * Remove credentials from a persisted blob: the API key and CLI token in
 * settings, and bot tokens, webhooks, paired owners and connector tokens in
 * the packs — a bot token in a backup file is remote control of this Mac.
 */
function stripSecrets(key: string, value: string): string {
  if (key !== SETTINGS_KEY && key !== GAPS_KEY && key !== PUBLISHED_KEY) return value;
  try {
    const parsed = JSON.parse(value);
    if (key === SETTINGS_KEY && parsed?.state) for (const f of SECRET_FIELDS) delete parsed.state[f];
    // Published listings are whole packs too, so they carry the same secrets.
    if (key === PUBLISHED_KEY && Array.isArray(parsed?.state?.listings)) {
      parsed.state.listings = parsed.state.listings.map((l: { gap: Gap }) => ({ ...l, gap: stripGapSecrets(l.gap) }));
    }
    if (key === GAPS_KEY && Array.isArray(parsed?.state?.gaps)) {
      // No passthrough of `env` / `mcpServers`: those routinely hold API keys
      // and access tokens. Keys stay, values are blanked, like a shared pack.
      parsed.state.gaps = parsed.state.gaps.map((g: Gap) => stripGapSecrets(g));
    }
    return JSON.stringify(parsed);
  } catch {
    // Unparseable blob: drop it rather than risk exporting a credential.
    return "";
  }
}

type ChannelSecrets = Pick<import("@/types/domain").Channel, "token" | "config" | "owners" | "remoteControl">;

/** This device's channel and connector secrets, by owner (agent or pack) and entry id. */
function deviceSecrets(store: Storage): Map<string, ChannelSecrets | string[] | undefined> {
  const out = new Map<string, ChannelSecrets | string[] | undefined>();
  try {
    const gaps: Gap[] = JSON.parse(store.getItem(GAPS_KEY) ?? "null")?.state?.gaps ?? [];
    const keep = (ownerId: string, channels: Gap["channels"] = []) => {
      for (const c of channels)
        out.set(`${ownerId}/ch/${c.id}`, {
          token: c.token,
          config: c.config,
          owners: c.owners,
          remoteControl: c.remoteControl,
        });
    };
    for (const g of gaps) {
      keep(g.id, g.channels);
      for (const a of g.agents) {
        keep(a.id, a.channels);
        for (const c of a.connectors) if (c.scopes) out.set(`${a.id}/co/${c.id}`, c.scopes);
      }
    }
  } catch {
    // Nothing worth keeping from a corrupt blob.
  }
  return out;
}

/** Every persisted Forge key, with credentials stripped out of the settings blob. */
export function collectBackup(store: Storage = localStorage): Record<string, string> {
  // Include the last few hundred milliseconds of edits still queued in memory.
  flushPendingWrites();
  const data: Record<string, string> = {};
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i)!;
    if (!isForgeKey(key) || key === GITHUB_PERMISSION_STORAGE) continue;
    const value = store.getItem(key);
    if (value === null) continue;
    const safe = stripSecrets(key, value);
    if (safe) data[key] = safe;
  }
  if (store === localStorage) {
    for (const [key, value] of Object.entries(pendingWriteSnapshot())) {
      if (!isForgeKey(key) || key === GITHUB_PERMISSION_STORAGE) continue;
      const safe = stripSecrets(key, value);
      if (safe) data[key] = safe;
    }
  }
  return data;
}

/**
 * Check a backup before anything on this device is touched: restoring wipes
 * the current data first, so a file that fails halfway must fail up front.
 * Returns the entries to write, with every pack normalized.
 */
export function validateBackup(data: unknown): Record<string, string> {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new InvalidPayload("Not a Forge backup file.");
  }
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(data)) {
    // Only Forge's own keys: a backup must not plant anything else in storage.
    if (!isForgeKey(key) || key === GITHUB_PERMISSION_STORAGE) continue;
    if (typeof value !== "string") throw new InvalidPayload(`Backup entry ${key} is not text.`);
    out[key] = value;
  }
  if (out[GAPS_KEY]) {
    let parsed: { state?: { gaps?: unknown } } & Record<string, unknown>;
    try {
      parsed = JSON.parse(out[GAPS_KEY]);
    } catch {
      throw new InvalidPayload("The backup's packs are corrupt.");
    }
    const gaps = parsed?.state?.gaps;
    if (gaps != null && !Array.isArray(gaps)) throw new InvalidPayload("The backup's packs are corrupt.");
    if (Array.isArray(gaps)) {
      parsed.state = { ...parsed.state, gaps: gaps.map((g) => normalizeGap(g, { allowNoAgents: true })) };
      out[GAPS_KEY] = JSON.stringify(parsed);
    }
  }
  return out;
}

/**
 * Replace Forge data with a backup's contents. The credentials already on this
 * device are preserved: a backup file carries none, so restoring one blindly
 * would log the user out of their own API key every time.
 */
export function applyBackup(raw: unknown, store: Storage = localStorage): void {
  // Validate first: nothing is removed unless the whole backup is usable.
  const data = validateBackup(raw);
  // Read this device's current state as it really is, then stop the stores
  // writing: the caller reloads next, and a queued write must not land on
  // top of the restore.
  flushPendingWrites();
  discardPendingWrites();
  const secrets = deviceSecrets(store);
  const current = store.getItem(SETTINGS_KEY);
  const keep: Record<string, string> = {};
  if (current) {
    try {
      const state = JSON.parse(current)?.state ?? {};
      for (const f of SECRET_FIELDS) if (state[f]) keep[f] = state[f];
    } catch {
      // Nothing worth keeping from a corrupt blob.
    }
  }

  const snapshot: Array<[string, string]> = [];
  for (const key of Object.keys(store)) {
    if (!isForgeKey(key)) continue;
    const value = store.getItem(key);
    if (value !== null) snapshot.push([key, value]);
    store.removeItem(key);
  }

  try {
    for (const [k, v] of Object.entries(data)) {
      // Defence in depth: a hand-edited file must not inject credentials either.
      store.setItem(k, stripSecrets(k, v) || v);
    }
  } catch (e) {
    // Out of quota or a locked store mid-way: put the device back exactly as
    // it was rather than leave a half-restored mix of old and new state.
    for (const key of Object.keys(store)) if (isForgeKey(key)) store.removeItem(key);
    for (const [k, v] of snapshot) store.setItem(k, v);
    throw e instanceof Error ? e : new Error("Restore failed; your previous data was kept.");
  }

  // Put this device's bot and connector credentials back on matching entries.
  if (secrets.size > 0) {
    try {
      const parsed = JSON.parse(store.getItem(GAPS_KEY) ?? "null");
      for (const g of parsed?.state?.gaps ?? []) {
        if (g.channels)
          g.channels = g.channels.map((c: Stored) => ({ ...c, ...(secrets.get(`${g.id}/ch/${c.id}`) as object) }));
        for (const a of g.agents ?? []) {
          a.channels = (a.channels ?? []).map((c: Stored) => ({
            ...c,
            ...(secrets.get(`${a.id}/ch/${c.id}`) as object),
          }));
          a.connectors = (a.connectors ?? []).map((c: Stored) => {
            const scopes = secrets.get(`${a.id}/co/${c.id}`);
            return scopes ? { ...c, scopes, status: "connected" } : c;
          });
        }
      }
      if (parsed) store.setItem(GAPS_KEY, JSON.stringify(parsed));
    } catch {
      // Unreadable restored blob: leave it.
    }
  }

  // Put this device's own credentials back on top of the restored settings.
  if (Object.keys(keep).length > 0) {
    const raw = store.getItem(SETTINGS_KEY);
    try {
      const parsed = raw ? JSON.parse(raw) : { state: {}, version: 0 };
      parsed.state = { ...(parsed.state ?? {}), ...keep };
      store.setItem(SETTINGS_KEY, JSON.stringify(parsed));
    } catch {
      // If the restored blob is unreadable, leave it; the user can re-enter.
    }
  }
}
