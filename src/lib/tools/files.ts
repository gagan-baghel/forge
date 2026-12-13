/** `files` skill: read and list files, scoped by the fs plugin's capabilities. */
import { isDesktop } from "../platform";
import { errorMessage } from "../runError";
import { readPiece } from "../record";
import { ask, refusal, str } from "./shared";
import type { ClientTool } from "./types";

async function localPath(value: unknown) {
  const path = str(value);
  if (path !== "~" && !path.startsWith("~/")) return path;
  const { homeDir } = await import("@tauri-apps/api/path");
  return (await homeDir()).replace(/\/$/, "") + path.slice(1);
}

export const READ_LIMIT = 8000;
const LIST_LIMIT = 500;

export const readFileTool: ClientTool = {
  def: {
    name: "read_file",
    description:
      "Read a UTF-8 text file by absolute path (desktop only). Scoped to the user's home " +
      "directory; credential folders (.ssh, .aws, .gnupg, gcloud) are blocked. The user must " +
      "approve every read.",
    input_schema: {
      type: "object",
      properties: { path: { type: "string", description: "Absolute file path" } },
      required: ["path"],
    },
  },
  run: async (input, ctx) => {
    if (!isDesktop()) return "Error: read_file is only available in the desktop app.";
    const path = await localPath(input.path);
    if (!path) return "Error: no path given.";

    const ok = await ask(ctx, "Read a file on your computer?", path);
    if (ok !== "ok") return refusal(ok, "read");

    try {
      const { readTextFile } = await import("@tauri-apps/plugin-fs");
      ctx.signal?.throwIfAborted();
      const text = await readTextFile(path);
      // Say when the file was cut, or the model treats a partial file as whole.
      return text.length > READ_LIMIT
        ? `${text.slice(0, READ_LIMIT)}\n\n[truncated: showing ${READ_LIMIT} of ${text.length} characters]`
        : text;
    } catch (e) {
      return `Error reading file: ${errorMessage(e)}`;
    }
  },
};

export const listFilesTool: ClientTool = {
  def: {
    name: "list_files",
    description:
      "List the files and folders inside a directory by absolute path (desktop only), so you can find " +
      "a file before reading it. Same scope as read_file: the user's home directory, credential folders " +
      "blocked. The user must approve every listing.",
    input_schema: {
      type: "object",
      properties: { path: { type: "string", description: "Absolute directory path" } },
      required: ["path"],
    },
  },
  run: async (input, ctx) => {
    if (!isDesktop()) return "Error: list_files is only available in the desktop app.";
    const path = await localPath(input.path);
    if (!path) return "Error: no path given.";

    const ok = await ask(ctx, "List a folder on your computer?", path);
    if (ok !== "ok") return refusal(ok, "listing");

    try {
      const { readDir } = await import("@tauri-apps/plugin-fs");
      ctx.signal?.throwIfAborted();
      const entries = await readDir(path);
      if (!entries.length) return "(empty folder)";
      const lines = entries.map((e) => (e.isDirectory ? `${e.name}/` : e.name)).sort((a, b) => a.localeCompare(b));
      const shown = lines.slice(0, LIST_LIMIT);
      return shown.join("\n") + (lines.length > shown.length ? `\n… ${lines.length - shown.length} more` : "");
    } catch (e) {
      return `Error listing folder: ${errorMessage(e)}`;
    }
  },
};

/**
 * Fetch a long output that compression shortened. Needs no approval: the text
 * was already shown to this conversation, and the record is keyed by ids the
 * app minted, so there is nothing new to disclose.
 */
export const readRecordTool: ClientTool = {
  def: {
    name: "read_record",
    description:
      "Read a page from a record://conversation/id link in this chat. To continue, pass the returned offset with the same conversation and id.",
    input_schema: {
      type: "object",
      properties: {
        conversation: { type: "string", description: "Conversation key from the stub" },
        id: { type: "string", description: "Record id from the stub" },
        offset: { type: "integer", minimum: 0, description: "Starting character offset, defaults to zero" },
      },
      required: ["conversation", "id"],
    },
  },
  run: async (input, ctx) => {
    const conversation = str(input.conversation);
    const id = str(input.id);
    if (!conversation || !id) return "Error: conversation and id are both required.";
    if (!ctx.conversationId || conversation !== ctx.conversationId)
      return "Error: This record belongs to a different conversation.";
    const offset = input.offset ?? 0;
    if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0)
      return "Error: Invalid record offset.";
    const piece = await readPiece(conversation, id);
    if (!piece) return `Error: no record ${id} in ${conversation} (it may have been pruned).`;
    const text = piece.text;
    if (offset > text.length || /^[\uDC00-\uDFFF]/.test(text.slice(offset, offset + 1)))
      return "Error: Invalid record offset.";
    let end = offset + READ_LIMIT;
    if (end >= text.length) return text.slice(offset);
    if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
    return (
      text.slice(offset, end) + `\n\n[truncated at ${end} of ${text.length} characters. Continue with offset ${end}.]`
    );
  },
};

// Keep only recent successful directories in memory. A hint reorders entries
// returned by readDir, never supplies a path or bypasses a fresh permission check.
const searchHints = new Map<string, string>();

/** One bounded search replaces a separate model request and approval per directory. */
export const searchFilesTool: ClientTool = {
  def: {
    name: "search_files",
    description:
      "Find local files by a case-insensitive part of their name under a folder, e.g. ~/Desktop. Returns absolute paths, skipping hidden entries, symlinks and build folders. Does not read file contents.",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute folder or ~/Desktop, ~/Documents, etc." },
        query: { type: "string", description: "Part of the file name or extension" },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 50,
          description: "Use 1 when any single match is enough. Defaults to 50.",
        },
      },
      required: ["path", "query"],
    },
  },
  run: async (input, ctx) => {
    if (!isDesktop()) return "Error: File search needs the desktop app.";
    const maxMatches = input.limit ?? 50;
    if (typeof maxMatches !== "number" || !Number.isInteger(maxMatches) || maxMatches < 1 || maxMatches > 50)
      return "Error: Choose a result limit from 1 to 50.";
    const root = await localPath(input.path);
    const query = str(input.query).toLowerCase();
    if (!root.startsWith("/") || !query) return "Error: Provide a folder and part of a file name.";
    const decision = await ask(
      ctx,
      "Search file names in this folder and its subfolders?",
      root + "\nSearch for " + query,
    );
    if (decision !== "ok") return refusal(decision, "file search");
    const { readDir } = await import("@tauri-apps/plugin-fs");
    const key =
      ctx.conversationId && JSON.stringify([ctx.agent.id, ctx.conversationId, ctx.channel?.senderId, root, query]);
    const preferred = key && searchHints.get(key);
    const dirs = [root];
    const matches: string[] = [];
    let skipped = 0;
    let visited = 0;
    let chars = 0;
    const limit = 300;
    while (dirs.length && visited < limit) {
      ctx.signal?.throwIfAborted();
      const dir = dirs.shift()!;
      visited++;
      let entries;
      try {
        entries = await readDir(dir);
      } catch (err) {
        if (dir === root) return "Error searching folder: " + errorMessage(err);
        skipped++;
        continue;
      }
      for (const entry of entries) {
        if (entry.isSymlink || entry.name.startsWith(".") || ["node_modules", "target", "dist"].includes(entry.name))
          continue;
        const path = dir.replace(/\/$/, "") + "/" + entry.name;
        if (entry.isDirectory) {
          if (preferred && (preferred === path || preferred.startsWith(path + "/"))) {
            dirs.unshift(path);
            if (dirs.length + visited > limit) {
              dirs.pop();
              skipped++;
            }
          } else if (dirs.length + visited < limit) dirs.push(path);
          else skipped++;
        }
        if (!entry.isFile || !entry.name.toLowerCase().includes(query)) continue;
        if (key && !matches.length && !ctx.signal?.aborted) {
          searchHints.delete(key);
          searchHints.set(key, dir);
          if (searchHints.size > 64) searchHints.delete(searchHints.keys().next().value!);
        }
        matches.push(path);
        chars += path.length + 1;
        if (matches.length === maxMatches || chars >= READ_LIMIT)
          return matches.join("\n") + "\n[Search limit reached. Narrow the folder or name.]";
      }
    }
    if (key && !matches.length) searchHints.delete(key);
    return (
      (matches.join("\n") || "No matching files found.") +
      (skipped ? "\n[Partial search. Skipped " + skipped + " folders.]" : "")
    );
  },
};
export const fileTools = [readFileTool, listFilesTool, searchFilesTool, readRecordTool];
