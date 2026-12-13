/**
 * The conversation record, from the app's side.
 *
 * History sent to a model is trimmed to a budget; what is trimmed still has
 * to exist so a later prompt can name it and fetch it back. Each message and
 * tool result is written here once, under an id derived from its position, and
 * never rewritten. The native side owns the files (see `src-tauri/src/record.rs`):
 * app data folder, 0700, a 2000-piece cap per conversation.
 *
 * Nothing here is allowed to break a turn: a record that cannot be written is
 * a lost stub, not a failed answer.
 */
import { invoke, isDesktop } from "./platform";
import type { ApiContent, ApiMessage } from "./claude/types";

export interface RecordedPiece {
  id: string;
  kind: string;
  bytes: number;
  text: string;
}

/** Store one piece. Resolves to its id, or undefined when it could not be kept. */
export async function recordPiece(
  conversation: string,
  key: string,
  kind: "user" | "assistant" | "tool",
  text: string,
): Promise<string | undefined> {
  if (!isDesktop() || !text) return undefined;
  try {
    return await invoke<string>("record_put", { conversation, key, kind, text });
  } catch {
    return undefined;
  }
}

/** Fetch a piece back; null when it is gone (cleared, or older than the cap). */
export async function readPiece(conversation: string, id: string): Promise<RecordedPiece | null> {
  if (!isDesktop()) return null;
  try {
    return await invoke<RecordedPiece | null>("record_get", { conversation, id });
  } catch {
    return null;
  }
}

/** Forget a conversation's record, when its chat is deleted. */
export async function clearRecord(conversation: string): Promise<void> {
  if (!isDesktop()) return;
  try {
    await invoke("record_clear", { conversation });
  } catch {
    // A record nobody points at any more is a few files, not a problem.
  }
}

/**
 * Note that a step's history was shortened to fit its budget. Observability
 * only: it explains why an agent forgot something, and is never read to build a
 * prompt. A failure here must not touch the turn.
 */
export async function noteTrim(
  conversation: string,
  turn: number,
  step: number,
  beforeTokens: number,
  afterTokens: number,
): Promise<void> {
  if (!isDesktop() || afterTokens >= beforeTokens) return;
  try {
    await invoke("record_trim", { conversation, turn, step, beforeTokens, afterTokens });
  } catch {
    // Losing a trim note loses a measurement, not a message.
  }
}

/** Flatten one request message to the text a record piece holds. Images are named, not stored. */
function messageText(message: ApiMessage): string {
  if (typeof message.content === "string") return message.content;
  return message.content
    .map((block: ApiContent) => {
      switch (block.type) {
        case "text":
          return block.text;
        case "tool_use":
          return `[tool_use ${block.name}] ${JSON.stringify(block.input ?? {})}`;
        case "tool_result": {
          const parts: string[] =
            typeof block.content === "string"
              ? [block.content]
              : block.content.map((b) => (b.type === "text" ? b.text : `[image ${b.source.media_type}]`));
          return `[tool_result${block.is_error ? " error" : ""}] ${parts.join("\n")}`;
        }
        default:
          return `[${block.type}]`;
      }
    })
    .join("\n");
}

/**
 * Record a step's request as it goes to the model. Keys are
 * `<conversation>/<turn>/<index>`, so the first `offset` messages, which
 * earlier steps already wrote, are skipped and each message is written once.
 * Returns how many of the request's messages now exist in the record.
 */
export async function recordRequest(
  conversation: string,
  turn: number | string,
  messages: ApiMessage[],
  offset = 0,
  toolsRecorded = false,
): Promise<number> {
  if (!isDesktop()) return offset;
  let done = offset;
  for (let i = offset; i < messages.length; i++) {
    const content = messages[i].content;
    if (toolsRecorded && Array.isArray(content) && content.every((b) => b.type === "tool_result")) {
      done = i + 1;
      continue;
    }
    const kind = messages[i].role === "assistant" ? "assistant" : "user";
    await recordPiece(conversation, `${conversation}/${turn}/${i}`, kind, messageText(messages[i]));
    done = i + 1;
  }
  return done;
}
