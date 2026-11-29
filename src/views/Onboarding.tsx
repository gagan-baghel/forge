import { useState } from "react";
import { useSettings } from "@/stores/settings";
import { Button, Field } from "@/components/ui";
import { Icon } from "@/components/Icon";
import { BotFace } from "@/components/BotFace";

export function OnboardingView() {
  const [name, setName] = useState("");
  return (
    <div className="grid min-h-screen place-items-center bg-bg px-6 py-10" data-tauri-drag-region>
      <div className="welcome-panel w-full max-w-md rounded-3xl p-7 sm:p-9">
        <div className="flex items-center justify-center gap-3" aria-hidden>
          <BotFace name="Scout" size={54} />
          <BotFace name="Muse" size={82} />
          <BotFace name="Smith" size={54} />
        </div>
        <h1 className="mt-7 text-3xl font-semibold tracking-tight">Welcome to Forge</h1>
        <p className="mt-3 text-[15px] leading-relaxed text-ink-2">
          Pick an assistant for writing, research, coding, and more.
        </p>
        <form
          className="mt-8 space-y-5"
          onSubmit={(event) => {
            event.preventDefault();
            const settings = useSettings.getState();
            if (name.trim()) settings.setUserName(name.trim());
            settings.completeOnboarding();
          }}
        >
          <Field label="What should we call you?" hint="Optional">
            <input
              className="input"
              autoFocus
              placeholder="Ada"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Button variant="primary" type="submit" className="w-full">
            Explore assistants <Icon name="chevron" size={16} />
          </Button>
        </form>
      </div>
    </div>
  );
}
