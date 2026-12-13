import { useEffect, useRef, useState } from "react";
import { readPiece, type RecordedPiece } from "@/lib/record";
import { parseRecordHref } from "@/lib/recordLink";

/**
 * Shows the full text behind a compressed stub.
 *
 * Compression replaces a long tool result with a stub naming its record id, so
 * the full text must be one click away — otherwise the shorthand is a dead end
 * for the person, even though the model can still fetch it with `read_record`.
 */

export function RecordViewer({ href, onClose }: { href: string; onClose: () => void }) {
  // Mounted per href by the caller (`key={record}`), so a new record gets fresh
  // state instead of the previous record's text under a new title.
  const parsed = parseRecordHref(href);
  const conversation = parsed?.conversation;
  const id = parsed?.id;
  const [piece, setPiece] = useState<RecordedPiece | null>(null);
  const [missing, setMissing] = useState(parsed === null);
  // Focus lands inside the dialog on open, so a keyboard or screen-reader user
  // is not left behind the overlay with Escape as the only way out.
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  useEffect(() => {
    if (conversation === undefined || id === undefined) return;
    let live = true;
    void readPiece(conversation, id).then((got) => {
      if (!live) return;
      if (got) setPiece(got);
      else setMissing(true);
    });
    return () => {
      live = false;
    };
  }, [conversation, id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Recorded output"
      onClick={onClose}
    >
      <div
        className="flex max-h-[80vh] w-full max-w-2xl flex-col overflow-hidden rounded-lg border border-border bg-surface shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
          <span className="text-[13px] font-medium text-ink">
            {missing ? "Record gone" : (piece?.kind ?? "Recorded output")}
            {piece ? ` · ${piece.bytes.toLocaleString()} bytes` : ""}
          </span>
          <button
            ref={closeRef}
            type="button"
            className="rounded px-2 py-1 text-[12px] text-ink-2 hover:bg-surface-2"
            onClick={onClose}
          >
            Close
          </button>
        </div>
        <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words p-4 font-mono text-xs leading-relaxed text-ink-2">
          {missing
            ? "This output was pruned from the record (conversations keep their newest 2000 pieces)."
            : (piece?.text ?? "Loading…")}
        </pre>
      </div>
    </div>
  );
}
