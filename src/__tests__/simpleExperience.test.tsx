import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { resetStores } from "@/test/reset";
import { useGaps } from "@/stores/gaps";
import { useSettings } from "@/stores/settings";
import { useConversations } from "@/stores/conversations";
import { useMemory } from "@/stores/memory";
import { useRoutines } from "@/stores/routines";
import { CreateAssistant } from "@/components/CreateAssistant";
import { Chat } from "@/views/agent/Chat";
import { MarketplaceView } from "@/views/Marketplace";
import * as platform from "@/lib/platform";
import { Shell } from "@/components/Shell";
import { KnowledgeView } from "@/views/Knowledge";
import RoutineDialog from "@/components/RoutineDialog";

beforeEach(resetStores);
function Location() {
  const { pathname, search } = useLocation();
  return (
    <p data-testid="location">
      {pathname}
      {search}
    </p>
  );
}
function assistant() {
  const gap = useGaps.getState().createGap({ name: "Writing", description: "" });
  return useGaps.getState().addAgent(gap.id, { name: "Buddy", role: "Writing help" });
}

describe("simple everyday flows", () => {
  it("saves a memory and creates a weekday routine from chat without sending the draft", async () => {
    const agent = assistant();
    const user = userEvent.setup();
    render(<Chat agent={agent} />);
    await user.type(screen.getByRole("textbox", { name: "Message" }), "Unsent draft");
    await user.click(screen.getByRole("button", { name: "Chat actions" }));
    await user.click(screen.getByRole("button", { name: "Remember something" }));
    await user.type(screen.getByLabelText(/What should they remember/), "I prefer short replies");
    await user.click(screen.getByRole("button", { name: "Remember" }));
    expect(useMemory.getState().forAgent(agent.id)[0]?.text).toBe("I prefer short replies");

    await user.click(screen.getByRole("button", { name: "Chat actions" }));
    await user.click(screen.getByRole("button", { name: "Schedule a routine" }));
    await user.type(screen.getByLabelText("Name", { exact: true }), "Briefing");
    await user.selectOptions(screen.getByLabelText("Repeat"), "weekdays");
    fireEvent.change(screen.getByLabelText("Time"), { target: { value: "08:30" } });
    await user.click(screen.getByRole("button", { name: "Create routine" }));
    expect(useRoutines.getState().routines).toMatchObject([
      { name: "Briefing", agentId: agent.id, cron: "30 8 * * 1-5" },
    ]);
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("Unsent draft");
    expect(useConversations.getState().conversations).toHaveLength(0);
  });

  it("preserves a saved custom schedule and its paused state when edited", async () => {
    const agent = assistant();
    const user = userEvent.setup();
    const routine = useRoutines.getState().add({
      name: "Original",
      agentId: agent.id,
      agentName: agent.name,
      cron: "15,45 8-10 * * 1,3",
      enabled: false,
      prompt: "Brief",
    });
    render(<RoutineDialog routine={routine} onClose={vi.fn()} />);
    const name = screen.getByLabelText("Name", { exact: true });
    await user.clear(name);
    await user.type(name, "Renamed");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(useRoutines.getState().routines).toMatchObject([
      { id: routine.id, name: "Renamed", cron: routine.cron, enabled: false },
    ]);
  });

  it("finds and previews a document with its audience", async () => {
    const agent = assistant();
    const user = userEvent.setup();
    useGaps.getState().addKnowledge(agent.id, { title: "Style guide", content: "Prefer plain words.", bytes: 19 });
    render(
      <MemoryRouter>
        <KnowledgeView />
      </MemoryRouter>,
    );
    const search = screen.getByRole("textbox", { name: "Search documents" });
    await user.type(search, "different");
    expect(screen.getByText("No matching documents")).toBeVisible();
    await user.clear(search);
    await user.type(search, "Buddy");
    await user.click(screen.getByRole("button", { name: /Style guide/ }));
    expect(screen.getByRole("dialog", { name: "Style guide" })).toHaveTextContent("Prefer plain words.");
    expect(screen.getByRole("dialog", { name: "Style guide" })).toHaveTextContent("Buddy only");
  });

  it("shows all generated portraits in Explore and gives every teammate in a built-in group a distinct face", () => {
    const { container } = render(
      <MemoryRouter>
        <MarketplaceView />
      </MemoryRouter>,
    );
    const positions = new Set<string>();
    for (const card of container.querySelectorAll(".card")) {
      const portraits = Array.from(card.querySelectorAll<HTMLElement>('[style*="assistant-portraits.webp"]'));
      const teamPositions = portraits.map((portrait) => portrait.style.backgroundPosition);
      expect(teamPositions.every(Boolean)).toBe(true);
      expect(new Set(teamPositions).size).toBe(portraits.length);
      for (const position of teamPositions) positions.add(position);
    }
    expect(positions.size).toBe(16);
  });

  it("keeps advanced destinations out of the main navigation until More is opened", async () => {
    render(
      <MemoryRouter>
        <Shell>
          <p>Hello</p>
        </Shell>
      </MemoryRouter>,
    );
    expect(screen.getByRole("link", { name: "Chats" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Terminal" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("link", { name: "Terminal" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.queryByRole("link", { name: "Terminal" })).not.toBeInTheDocument();
  });

  it("creates an assistant and opens its chat without exposing the pack builder", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <CreateAssistant />
        <Location />
      </MemoryRouter>,
    );
    await user.click(screen.getByRole("button", { name: "Create assistant" }));
    await user.type(screen.getByLabelText("Name"), "Buddy");
    await user.type(screen.getByLabelText("What should it help you with?"), "Writing friendly emails");
    await user.click(screen.getByRole("button", { name: "Start chatting" }));
    const agent = useGaps.getState().gaps[0].agents[0];
    expect(agent.systemPrompt).toContain("Writing friendly emails");
    expect(screen.getByTestId("location")).toHaveTextContent(`/agents/${agent.id}`);
    expect(agent.skills).toHaveLength(0);
  });

  it("creates a restricted assistant and takes the user directly to permissions", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <CreateAssistant />
        <Location />
      </MemoryRouter>,
    );
    await user.click(screen.getByRole("button", { name: "Create assistant" }));
    await user.type(screen.getByLabelText("Name"), "PR Reviewer");
    await user.type(screen.getByLabelText("What should it help you with?"), "Prepare draft pull requests");
    await user.selectOptions(screen.getByLabelText("Assistant type"), "restricted");
    await user.click(screen.getByRole("button", { name: "Set permissions" }));
    const agent = useGaps.getState().gaps[0].agents[0];
    expect(agent.execution).toBe("restricted");
    expect(agent.connectors).toEqual([]);
    expect(screen.getByTestId("location")).toHaveTextContent(`/agents/${agent.id}?tab=permissions`);
  });

  it("connects from the composer and keeps the draft without sending it", async () => {
    useSettings.setState({ runtime: "claude-code" });
    const user = userEvent.setup();
    render(<Chat agent={assistant()} />);
    const composer = screen.getByRole("textbox", { name: "Message" });
    await user.type(composer, "Help me outline a letter{Enter}");
    const dialog = screen.getByRole("dialog", { name: "Connect to start chatting" });
    expect(dialog).toBeVisible();
    expect(screen.queryByText(/Use ChatGPT/)).not.toBeInTheDocument();
    await user.type(screen.getByLabelText(/Anthropic API key/), "test-key");
    await user.click(screen.getByRole("button", { name: "Save and return to chat" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(composer).toHaveValue("Help me outline a letter");
    expect(useConversations.getState().conversations).toHaveLength(0);
    expect(useSettings.getState()).toMatchObject({ runtime: "api", apiKey: "test-key" });
  });

  it("offers an existing desktop login first without switching the connection until chosen", async () => {
    useSettings.setState({ runtime: "claude-code" });
    vi.spyOn(platform, "isDesktop").mockReturnValue(true);
    vi.spyOn(platform, "invoke").mockImplementation(async (command) => ({
      available: true,
      signed_in: command === "codex_cli_detect",
    }));
    const user = userEvent.setup();
    render(<Chat agent={assistant()} />);
    await user.click(screen.getByRole("button", { name: "Connect to chat" }));
    const connect = await screen.findByRole("button", { name: "Use ChatGPT" });
    expect(useSettings.getState().runtime).toBe("claude-code");
    await user.click(connect);
    expect(useSettings.getState().runtime).toBe("codex");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("opens a requested older conversation and New chat does not create blank history", async () => {
    const agent = assistant();
    const older = useConversations.getState().newConversation(agent.id);
    useConversations
      .getState()
      .appendMessage(older, { id: "old", role: "user", content: "Earlier conversation", createdAt: 1 });
    useConversations.getState().newConversation(agent.id);
    render(<Chat agent={agent} initialConversationId={older} />);
    expect(screen.getByText("Earlier conversation")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "New chat" }));
    expect(screen.queryByText("Earlier conversation")).not.toBeInTheDocument();
    expect(useConversations.getState().conversations).toHaveLength(2);
  });

  it("renders a bounded history and reveals earlier messages on demand", async () => {
    const agent = assistant();
    const id = useConversations.getState().newConversation(agent.id);
    for (let i = 0; i < 100; i++)
      useConversations
        .getState()
        .appendMessage(id, { id: String(i), role: "user", content: `Message number ${i}`, createdAt: i });
    render(<Chat agent={agent} />);
    expect(screen.queryByText("Message number 0")).not.toBeInTheDocument();
    expect(screen.getByText("Message number 99")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Show earlier messages" }));
    expect(screen.getByText("Message number 0")).toBeVisible();
  });

  it("does not send while an IME composition is confirming text", async () => {
    const agent = assistant();
    useSettings.setState({ apiKey: "test-key" });
    render(<Chat agent={agent} />);
    const input = screen.getByRole("textbox", { name: "Message" });
    fireEvent.change(input, { target: { value: "こんにちは" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(useConversations.getState().conversations).toHaveLength(0);
    expect(input).toHaveValue("こんにちは");
  });

  it("stops following streamed text when the reader scrolls up", () => {
    const agent = assistant();
    const id = useConversations.getState().newConversation(agent.id);
    useConversations.getState().appendMessage(id, { id: "a", role: "assistant", content: "Working", createdAt: 1 });
    render(<Chat agent={agent} />);
    const log = screen.getByRole("log");
    Object.defineProperties(log, {
      scrollHeight: { value: 1800 },
      clientHeight: { value: 400 },
      scrollTop: { value: 100, writable: true },
    });
    const scroll = vi.spyOn(log, "scrollTo");
    scroll.mockClear();
    fireEvent.scroll(log);
    expect(screen.getByRole("button", { name: /Jump to latest/ })).toBeVisible();
    expect(scroll).not.toHaveBeenCalled();
  });
});
