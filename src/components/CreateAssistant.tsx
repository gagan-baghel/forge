import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button, Field, Modal } from "./ui";
import { useGaps } from "@/stores/gaps";
import { useSettings } from "@/stores/settings";

export function CreateAssistant({ label = "Create assistant" }: { label?: string }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [restricted, setRestricted] = useState(false);
  const [purpose, setPurpose] = useState("");
  const navigate = useNavigate();
  const create = () => {
    if (!name.trim() || !purpose.trim()) return;
    const store = useGaps.getState();
    const pack = store.createGap({ name: name.trim(), description: purpose.trim() });
    const agent = store.addAgent(pack.id, {
      name: name.trim(),
      role: purpose.trim(),
      ...(restricted ? { execution: "restricted" as const } : {}),
      model: useSettings.getState().defaultModel,
      systemPrompt: `You are ${name.trim()}, a helpful assistant. Your purpose: ${purpose.trim()}. Use clear, everyday language. Ask for any details you need and be honest about what you can do.`,
    });
    setOpen(false);
    navigate(`/agents/${agent.id}${restricted ? "?tab=permissions" : ""}`);
  };
  return (
    <>
      <Button variant="primary" icon="plus" onClick={() => setOpen(true)}>
        {label}
      </Button>
      <Modal open={open} onClose={() => setOpen(false)} title="Make it your own">
        <form
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            create();
          }}
        >
          <p className="text-sm text-ink-2">
            Give your assistant a name and tell it how to help. You can customize the rest later.
          </p>
          <Field label="Name">
            <input
              className="input"
              autoFocus
              placeholder="e.g. My writing buddy"
              value={name}
              maxLength={80}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field label="What should it help you with?">
            <textarea
              className="input min-h-28 resize-y"
              placeholder="Help me write friendly emails and make my ideas clearer."
              value={purpose}
              onChange={(e) => setPurpose(e.target.value)}
            />
          </Field>
          <Field label="Assistant type">
            <select
              className="input"
              value={restricted ? "restricted" : "standard"}
              onChange={(event) => setRestricted(event.target.value === "restricted")}
            >
              <option value="standard">General assistant</option>
              <option value="restricted">Restricted GitHub assistant</option>
            </select>
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={!name.trim() || !purpose.trim()}>
              {restricted ? "Set permissions" : "Start chatting"}
            </Button>
          </div>
        </form>
      </Modal>
    </>
  );
}
