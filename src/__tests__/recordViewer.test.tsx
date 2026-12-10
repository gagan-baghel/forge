import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

const readPiece = vi.fn();
vi.mock("@/lib/record", () => ({ readPiece: (...a: unknown[]) => readPiece(...a) }));

import { RecordViewer } from "@/components/RecordViewer";
import { recordHref } from "@/lib/recordLink";

beforeEach(() => readPiece.mockReset());

describe("RecordViewer", () => {
  it("shows the full text behind a stub", async () => {
    readPiece.mockResolvedValue({ id: "rec-1", kind: "tool_result", text: "the whole output", bytes: 16 });
    render(<RecordViewer href={recordHref("chat-1", "rec-1")} onClose={() => {}} />);

    expect(await screen.findByText("the whole output")).toBeTruthy();
    expect(screen.getByText(/16 bytes/)).toBeTruthy();
    expect(readPiece).toHaveBeenCalledWith("chat-1", "rec-1");
  });

  it("says so when the piece was pruned instead of showing an empty box", async () => {
    readPiece.mockResolvedValue(undefined);
    render(<RecordViewer href={recordHref("chat-1", "rec-9")} onClose={() => {}} />);

    expect(await screen.findByText(/pruned from the record/)).toBeTruthy();
    expect(screen.getByText("Record gone")).toBeTruthy();
  });

  it("focuses the close button so the dialog is reachable from the keyboard", async () => {
    readPiece.mockResolvedValue({ id: "rec-1", kind: "tool_result", text: "x", bytes: 1 });
    render(<RecordViewer href={recordHref("chat-1", "rec-1")} onClose={() => {}} />);

    await waitFor(() => expect(document.activeElement?.textContent).toBe("Close"));
  });

  it("closes on Escape", () => {
    readPiece.mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(<RecordViewer href={recordHref("chat-1", "rec-1")} onClose={onClose} />);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });
});
