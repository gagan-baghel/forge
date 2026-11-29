import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { PageBody, PageHeader } from "@/components/Shell";
import { chatPath } from "@/lib/destinations";
import { Avatar, Button, Card, EmptyState } from "@/components/ui";
import { Icon } from "@/components/Icon";
import { marketplaceCatalog } from "@/lib/seed";
import { useGaps } from "@/stores/gaps";
import { usePublished } from "@/stores/published";
import type { MarketplaceListing } from "@/types/domain";
import { BotFace, BotStack } from "@/components/BotFace";

export function MarketplaceView() {
  const baseCatalog = useMemo(() => marketplaceCatalog(), []);
  const publishedListings = usePublished((s) => s.listings);
  const catalog = useMemo(() => [...publishedListings, ...baseCatalog], [publishedListings, baseCatalog]);
  const gaps = useGaps((s) => s.gaps);
  const installListing = useGaps((s) => s.installListing);
  const navigate = useNavigate();
  const [cat, setCat] = useState<string>("All");
  const [q, setQ] = useState("");

  const categories = ["All", ...Array.from(new Set(catalog.map((l) => l.category)))];
  const installedBySlug = new Map(gaps.map((g) => [g.slug, g]));
  const filtered = catalog.filter((l) => {
    if (cat !== "All" && l.category !== cat) return false;
    const hay = (l.gap.name + l.gap.description + l.gap.tags.join(" ")).toLowerCase();
    return hay.includes(q.toLowerCase());
  });

  const install = (l: MarketplaceListing) => {
    const g = installListing(l);
    navigate(chatPath(g));
  };

  return (
    <div>
      <PageHeader title="Explore" subtitle="Find an assistant by what you want to do." />
      <PageBody className="space-y-5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-full max-w-xs">
            <Icon name="search" size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-3" />
            <input
              className="input pl-8"
              aria-label="Search assistants"
              placeholder="What do you need help with?"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
          <select aria-label="Category" className="input w-auto" value={cat} onChange={(e) => setCat(e.target.value)}>
            {categories.map((c) => (
              <option key={c} value={c}>
                {c === "All" ? "All interests" : c}
              </option>
            ))}
          </select>
        </div>

        {filtered.length === 0 ? (
          <Card className="p-0">
            <EmptyState icon="store" title="No assistants match" body="Try a different search or category." />
          </Card>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {filtered.map((l) => {
              const installed = installedBySlug.get(l.gap.slug);
              return (
                <Card key={l.gap.slug} className="flex flex-col p-6">
                  <div className="portrait-stage mb-4 flex min-h-[82px] items-center justify-center rounded-2xl px-2 py-3">
                    {l.gap.agents.length > 1 ? (
                      <BotStack agents={l.gap.agents} size={36} max={5} />
                    ) : l.gap.agents[0] ? (
                      <BotFace name={l.gap.agents[0].name} size={48} />
                    ) : (
                      <Avatar name={l.gap.name} tint={l.gap.color} size={48} />
                    )}
                  </div>
                  <h3 className="text-base font-semibold">{l.gap.name}</h3>
                  {l.gap.agents.length > 1 && (
                    <p className="mt-1 text-xs text-ink-3">Group chat · {l.gap.agents.length} teammates</p>
                  )}
                  <p className="mt-3 line-clamp-3 flex-1 text-sm leading-relaxed text-ink-2">{l.gap.description}</p>
                  <div className="mt-4">
                    {installed ? (
                      <Button className="w-full" icon="message" onClick={() => navigate(chatPath(installed))}>
                        Open chat
                      </Button>
                    ) : (
                      <Button className="w-full" icon="message" onClick={() => install(l)}>
                        Start chatting
                      </Button>
                    )}
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </PageBody>
    </div>
  );
}
