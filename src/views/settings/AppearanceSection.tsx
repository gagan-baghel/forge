import { Card, CardHeader, Field } from "@/components/ui";
import { useSettings } from "@/stores/settings";
import type { ThemeName } from "@/types/domain";

const THEMES: { id: ThemeName; label: string }[] = [
  { id: "dusk", label: "Dark" },
  { id: "paper", label: "Light" },
  { id: "system", label: "System" },
];

function ThemePreview({ theme }: { theme: ThemeName }) {
  const dark = "rgb(var(--dusk-swatch))";
  const light = "rgb(var(--paper-swatch))";
  const background =
    theme === "dusk" ? dark : theme === "paper" ? light : `linear-gradient(110deg, ${light} 50%, ${dark} 50%)`;
  return (
    <span aria-hidden className="flex h-12 items-end rounded-lg border border-border p-2" style={{ background }}>
      <span className="h-1.5 w-7 rounded-full bg-[#7594fa]" />
    </span>
  );
}

export function AppearanceSection() {
  const { theme, setTheme, userName, setUserName } = useSettings();
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="Theme" hint="Choose a look for Forge. System follows your device setting." />
        <fieldset aria-label="Theme" className="grid grid-cols-3 gap-2 sm:gap-3">
          {THEMES.map((option) => (
            <label key={option.id} className="relative block min-w-0 cursor-pointer">
              <input
                type="radio"
                name="forge-theme"
                value={option.id}
                checked={theme === option.id}
                onChange={() => setTheme(option.id)}
                className="peer sr-only"
              />
              <span className="block rounded-xl border border-border p-1.5 text-sm text-ink-2 transition-colors hover:bg-surface-2 peer-checked:border-brand peer-checked:bg-brand/10 peer-checked:text-ink peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-brand sm:p-2">
                <ThemePreview theme={option.id} />
                <span className="mt-1.5 block text-center font-medium">{option.label}</span>
              </span>
            </label>
          ))}
        </fieldset>
      </Card>
      <Card>
        <Field label="Display name">
          <input
            className="input"
            value={userName}
            placeholder="Your name"
            onChange={(event) => setUserName(event.target.value)}
          />
        </Field>
      </Card>
    </div>
  );
}
