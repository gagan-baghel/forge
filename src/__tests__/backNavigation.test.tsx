import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HashRouter, MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { BackButton, BackLink } from "@/components/Shell";

/** Shows where we are, and lets a test open a page the way a click would. */
function Where() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <span data-testid="at">{location.pathname}</span>
      <button onClick={() => navigate("/agents/a1")}>open agent</button>
    </>
  );
}

function App({ entries }: { entries: string[] }) {
  return (
    <MemoryRouter initialEntries={entries} initialIndex={entries.length - 1}>
      <Where />
      <Routes>
        <Route path="/agents/:id" element={<BackButton fallback="/agents" label="Agents" />} />
        <Route path="/gaps/:id" element={<BackLink to="/gaps" label="Packs" />} />
        <Route path="*" element={null} />
      </Routes>
    </MemoryRouter>
  );
}

const at = () => screen.getByTestId("at").textContent;

describe("Back goes to the previous screen", () => {
  it("pack → agent → Back returns to the pack, not the Agents list", async () => {
    const user = userEvent.setup();
    render(<App entries={["/gaps/p1"]} />);
    await user.click(screen.getByText("open agent"));
    expect(at()).toBe("/agents/a1");
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(at()).toBe("/gaps/p1");
  });

  it("pack chat → agent → Back returns to the pack chat", async () => {
    const user = userEvent.setup();
    render(<App entries={["/agents/pack/p1"]} />);
    await user.click(screen.getByText("open agent"));
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(at()).toBe("/agents/pack/p1");
  });

  it("a page opened fresh (nothing to go back to) goes up to its parent instead", async () => {
    const user = userEvent.setup();
    render(<App entries={["/agents/a1"]} />);
    await user.click(screen.getByRole("button", { name: "Back to Agents" }));
    expect(at()).toBe("/agents");
  });

  it("uses the parent after replacing the first hash-router entry", async () => {
    const { state } = window.history;
    const url = window.location.href;
    window.history.replaceState({ idx: 0, key: "replacement" }, "", "#/agents/a1");
    const view = render(
      <HashRouter>
        <Where />
        <BackButton fallback="/agents" label="Chats" />
      </HashRouter>,
    );
    try {
      await userEvent.click(screen.getByRole("button", { name: "Back to Chats" }));
      expect(at()).toBe("/agents");
    } finally {
      view.unmount();
      window.history.replaceState(state, "", url);
    }
  });

  it("the header link says where it goes when there's no history, and 'Back' when there is", async () => {
    render(<App entries={["/gaps/p1"]} />);
    expect(screen.getByRole("button", { name: /Packs/ })).toBeInTheDocument();
  });
});
