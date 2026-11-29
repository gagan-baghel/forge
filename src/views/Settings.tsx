import { useSearchParams } from "react-router-dom";
import { Tabs } from "@/components/ui";
import { useSettings } from "@/stores/settings";
import { PageBody, PageHeader } from "@/components/Shell";
import { isDesktop } from "@/lib/platform";
import { ApiSection } from "./settings/ApiSection";
import { RuntimeSection } from "./settings/RuntimeSection";
import { RemoteSection } from "./settings/RemoteSection";
import { AppearanceSection } from "./settings/AppearanceSection";
import { PricingSection } from "./settings/PricingSection";
import { DataSection } from "./settings/DataSection";
import { UpdateCheck } from "./settings/UpdateCheck";

const APP_VERSION = __APP_VERSION__;

const TABS = [
  { id: "connection", label: "Connection", icon: "plug" },
  { id: "appearance", label: "Appearance", icon: "settings" },
  { id: "phone", label: "Phone access", icon: "phone" },
  { id: "data", label: "Your data", icon: "book" },
];

export function SettingsView() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.find((t) => t.id === params.get("tab"))?.id ?? "connection";
  const setTab = (tab: string) => setParams({ tab }, { replace: true });
  const runtime = useSettings((s) => s.runtime);
  return (
    <div>
      <PageHeader
        title="Settings"
        subtitle="Choose how Forge connects and make it feel like yours."
        actions={isDesktop() ? <UpdateCheck /> : undefined}
      />
      <PageBody className="max-w-3xl space-y-5">
        <Tabs tabs={TABS} value={tab} onChange={setTab} className="flex-wrap gap-y-2 border-b border-border pb-1" />
        {tab === "connection" && (
          <>
            <RuntimeSection />
            {runtime === "api" && <ApiSection />}
            <details className="rounded-xl border border-border p-4">
              <summary className="cursor-pointer text-sm font-medium text-ink-2">Model pricing</summary>
              <div className="mt-4">
                <PricingSection />
              </div>
            </details>
          </>
        )}
        {tab === "appearance" && <AppearanceSection />}
        {tab === "phone" && <RemoteSection />}
        {tab === "data" && <DataSection />}
        <p className="text-center text-xs text-ink-3">Forge {APP_VERSION} · Saved on this device</p>
      </PageBody>
    </div>
  );
}
