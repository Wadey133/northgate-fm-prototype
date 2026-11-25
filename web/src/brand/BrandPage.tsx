// The brand sheet: the group mark and the Ireland endorsement on light and dark, app icon sizes, the group family and
// the palette. Reached from Settings → Brand. Colours here are the fixed brand colours, not the light/dark tokens.
import type { ReactNode } from "react";
import { BRAND } from "./mark";
import { ENTITIES, Logo, Mark, type Entity } from "./Logo";

const SWATCHES: { name: string; hex: string; dark: boolean }[] = [
  { name: "Bridge Navy (group)", hex: BRAND.navy, dark: true },
  { name: "Electric Teal (accent on dark)", hex: BRAND.teal, dark: false },
  { name: "Deep Teal (text on light)", hex: BRAND.deepTeal, dark: true },
  { name: "Sandstone", hex: BRAND.sandstone, dark: false },
  { name: "Night Slate (app default)", hex: BRAND.nightSlate, dark: true },
  { name: "Liffey Green (Ireland tag)", hex: BRAND.liffey, dark: true },
  { name: "Liffey Mist (highlight)", hex: BRAND.liffeyMist, dark: false },
];

function Panel({ tone, label, children }: { tone: "light" | "dark"; label: string; children: ReactNode }) {
  return (
    <figure className="flex min-h-56 flex-col justify-between gap-6 rounded-card border border-ink-700/60 p-5 sm:p-8"
      style={{ background: tone === "light" ? "#FFFFFF" : BRAND.nightSlate }}>
      <div className="flex flex-1 items-center">{children}</div>
      <figcaption className="text-xs" style={{ color: tone === "light" ? "#566573" : "#93A4B5" }}>{label}</figcaption>
    </figure>
  );
}

function Pair({ entity, title, note }: { entity: Entity; title: string; note: string }) {
  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold">{title}</h2>
        <p className="text-xs text-mist-400">{note}</p>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel tone="light" label="Primary, on light"><Logo entity={entity} tone="light" size="lg" /></Panel>
        <Panel tone="dark" label="Primary, on dark (app default)"><Logo entity={entity} tone="dark" size="lg" /></Panel>
      </div>
    </section>
  );
}

export function BrandPage() {
  return (
    <main className="mx-auto max-w-6xl space-y-10 px-4 py-6 sm:px-6 sm:py-10">
      <header className="space-y-1">
        <p className="text-xs font-semibold tracking-[0.2em] text-teal-400 uppercase">Brand</p>
        <h1 className="text-2xl font-semibold">Northgate FM brand mark</h1>
        <p className="max-w-2xl text-sm text-mist-300">A single-arch stone bridge, after Skerne Bridge in Darlington (1825). One mark across the group: each country adds its endorsement tag, so a new country follows the same pattern.</p>
      </header>

      <Pair entity="group" title="Group mark" note="Northgate FM · UK · trades in pounds (£ GBP)" />
      <Pair entity="ie" title="Northgate FM Ireland: subsidiary mark" note="Dublin · trades in euro (€ EUR) · same group mark, country endorsement" />

      <div className="grid gap-4 lg:grid-cols-2">
        <figure className="flex flex-col justify-between gap-6 rounded-card border border-ink-700/60 bg-ink-900 p-5 sm:p-8">
          <div className="flex flex-1 items-end justify-center gap-8">
            <Mark size={96} title="App icon, 96 px" />
            <Mark size={48} title="Home screen, 48 px" />
            <Mark size={24} title="Favicon, 24 px (simplified)" />
          </div>
          <figcaption className="text-xs text-mist-400">App icon, home screen and favicon (simplified at small sizes)</figcaption>
        </figure>
        <figure className="flex flex-col justify-between gap-5 rounded-card border border-ink-700/60 bg-ink-900 p-5 sm:p-8">
          <ul className="space-y-4">
            {(Object.keys(ENTITIES) as Entity[]).map((k) => (
              <li key={k} className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <Logo entity={k} size="sm" tagline={k !== "group"} />
                <span className="text-xs text-mist-400">{ENTITIES[k].context}</span>
              </li>
            ))}
          </ul>
          <figcaption className="text-xs text-mist-400">Group family. In the app header the mark alone is used on phones.</figcaption>
        </figure>
      </div>

      <section className="space-y-4">
        <h2 className="text-lg font-semibold">Palette</h2>
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {SWATCHES.map((s) => (
            <li key={s.hex} className="rounded-xl border border-ink-700/60 px-4 py-3" style={{ background: s.hex, color: s.dark ? "#FFFFFF" : BRAND.nightSlate }}>
              <p className="text-sm font-semibold">{s.name}</p>
              <p className="font-mono text-xs opacity-85">{s.hex}</p>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
