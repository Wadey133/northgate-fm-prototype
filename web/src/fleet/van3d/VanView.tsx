// The van view (Prompt 22): a wireframe of the van with lines out to live details on each part. Laptop: labels either side
// of the drawing. Phone, and narrow screens: the drawing with the parts as large buttons under it. 3D where the device can;
// a flat drawing of the same lines when it can't, or when reduced motion is on. Always on dark slate, in both themes.
import { Component, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { getJson } from "../../api";
import { useLive } from "../../live";
import { flat, vanShape, type Point, type Size } from "./shape";
import type { Projected } from "./VanScene";

export type Tone = "ok" | "amber" | "rose";
interface Repair { reference: string; title: string; status: string; when: string | null; place: string | null }
interface Part { id: string; label: string; headline: string; tone: Tone; lines: { text: string; tone: Tone }[]; repairs: Repair[]; panels?: { panel: string; text: string; tone: Tone }[]; clipId?: string | null }
interface VanParts { vanId: string; registration: string; electric: boolean; size: Size; parts: Part[] }

const VanScene = lazy(() => import("./VanScene"));

/** The dark palette, whatever the page's theme: the drawing is made for it. */
const DARK = {
  "--color-ink-950": "#0b1720", "--color-ink-900": "#0f1d29", "--color-ink-850": "#132331", "--color-ink-800": "#172a39", "--color-ink-700": "#223849", "--color-ink-600": "#31495c",
  "--color-mist-400": "#93a4b5", "--color-mist-300": "#b5c3d0", "--color-mist-200": "#ccd7e0", "--color-mist-100": "#f4f7f8",
  "--color-teal-400": "#2dd4bf", "--color-amber-400": "#f5b544", "--color-rose-400": "#f2667a", colorScheme: "dark",
} as CSSProperties;
const HEX: Record<Tone, string> = { ok: "#2dd4bf", amber: "#f5b544", rose: "#f2667a" };
const TEXT: Record<Tone, string> = { ok: "text-mist-100", amber: "text-amber-400", rose: "text-rose-400" };
const BORDER: Record<Tone, string> = { ok: "border-ink-700", amber: "border-amber-400/60", rose: "border-rose-400/60" };
/** Left and right of the drawing, top to bottom, so the lines cross as little as they can. */
const LEFT = ["cab", "dashboard", "tyre_fl", "tyre_fr", "energy"];
const RIGHT = ["body", "load", "doors", "tyre_rl", "tyre_rr"];

function can3d(): boolean {
  try {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
    const c = document.createElement("canvas");
    const gl = c.getContext("webgl2");
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    return gl !== null;
  } catch {
    return false;
  }
}

/** If the 3D code cannot load (offline, say), show the flat drawing instead. */
class Guard extends Component<{ onFail: () => void; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override componentDidCatch() { this.props.onFail(); }
  override render() { return this.state.failed ? null : this.props.children; }
}

function Flat({ size, electric, tones, selected, marks, onProject }: { size: Size; electric: boolean; tones: Record<string, Tone>; selected: string | null; marks: { panel: string; tone: Tone }[]; onProject: (p: Record<string, Projected>) => void }) {
  const shape = useMemo(() => vanShape(size, electric), [size, electric]);
  const ref = useRef<SVGSVGElement>(null);
  const all = useMemo(() => shape.groups.flatMap((g) => g.segments.flat()).map((p) => flat(p)), [shape]);
  const [x0, x1, y0, y1] = [Math.min(...all.map((p) => p[0])) - 0.2, Math.max(...all.map((p) => p[0])) + 0.2, Math.min(...all.map((p) => p[1])) - 0.2, Math.max(...all.map((p) => p[1])) + 0.2];
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = () => {
      const w = el.clientWidth, h = el.clientHeight;
      const k = Math.min(w / (x1 - x0), h / (y1 - y0));
      const ox = (w - (x1 - x0) * k) / 2, oy = (h - (y1 - y0) * k) / 2;
      const at = (p: Point): Projected => { const [x, y] = flat(p); return { x: ox + (x - x0) * k, y: oy + (y - y0) * k, behind: p[2] > 0.5 }; };
      onProject(Object.fromEntries(Object.entries(shape.anchors).map(([k2, p]) => [k2, at(p)])));
    };
    place();
    const o = new ResizeObserver(place);
    o.observe(el);
    return () => o.disconnect();
  }, [shape, onProject, x0, x1, y0, y1]);
  return (
    <svg ref={ref} viewBox={`${x0} ${y0} ${x1 - x0} ${y1 - y0}`} className="absolute inset-0 size-full" role="img" aria-label="Drawing of the van" data-testid="van-flat">
      {shape.groups.map((g, i) => {
        const tone = (g.part && tones[g.part]) || "ok";
        const on = g.part !== null && g.part === selected;
        return <path key={i} d={g.segments.map(([a, b]) => { const [p, q] = [flat(a), flat(b)]; return `M${p[0].toFixed(3)} ${p[1].toFixed(3)}L${q[0].toFixed(3)} ${q[1].toFixed(3)}`; }).join("")}
          fill="none" stroke={HEX[tone]} strokeWidth={g.faint ? 0.008 : on ? 0.028 : tone === "ok" ? 0.013 : 0.022} strokeOpacity={g.faint ? 0.2 : on || tone !== "ok" ? 1 : 0.8} strokeLinecap="round" data-part={g.part ?? undefined} data-tone={tone} />;
      })}
      {marks.map((m, i) => { const at = shape.panels[m.panel]; if (!at) return null; const [x, y] = flat(at); return <circle key={i} cx={x} cy={y} r={0.07} fill={HEX[m.tone]} />; })}
    </svg>
  );
}

function Label({ part, on, onPick, refOf }: { part: Part; on: boolean; onPick: () => void; refOf: (el: HTMLButtonElement | null) => void }) {
  const repair = part.repairs[0];
  return (
    <button ref={refOf} onClick={onPick} aria-pressed={on} data-testid={`part-${part.id}`} data-tone={part.tone}
      className={`min-h-14 w-full rounded-xl border bg-ink-900/90 px-3 py-2 text-left transition ${on ? "border-teal-400" : BORDER[part.tone]}`}>
      <span className="block text-xs text-mist-400">{part.label}</span>
      <span className={`block text-sm font-medium ${TEXT[part.tone]}`}>{part.headline}</span>
      {repair && <span className="block text-xs text-mist-300">{repair.reference}: {repair.status === "booked" ? `booked${repair.when ? ` ${repair.when}` : ""}` : "to book"}</span>}
    </button>
  );
}

export function VanView({ url, compact = false }: { url: string; compact?: boolean }) {
  const [d, setD] = useState<VanParts | null>(null);
  const [failed, setFailed] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [use3d, setUse3d] = useState(can3d);
  const [wide, setWide] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const labels = useRef(new Map<string, HTMLButtonElement>());
  const wires = useRef(new Map<string, SVGPolylineElement>());
  const dots = useRef(new Map<string, SVGCircleElement>());

  const load = useCallback(() => getJson<VanParts>(url).then((v) => { setD(v); setFailed(false); }).catch(() => setFailed(true)), [url]);
  useEffect(() => { void load(); }, [load]);
  useLive((changes) => { if (!changes.length || changes.some((c) => ["van_events", "vans", "fleet_work_orders", "van_inspections", "van_handovers", "stock_counts", "tools"].includes(c.table))) void load(); });
  useEffect(() => {
    const m = window.matchMedia("(prefers-reduced-motion: reduce)");
    const f = () => setUse3d(can3d());
    m.addEventListener("change", f);
    return () => m.removeEventListener("change", f);
  }, []);
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const o = new ResizeObserver(() => setWide(!compact && el.clientWidth >= 860));
    o.observe(el);
    return () => o.disconnect();
  }, [compact, d === null]);

  const tones = useMemo(() => Object.fromEntries((d?.parts ?? []).map((p) => [p.id, p.tone])) as Record<string, Tone>, [d]);
  // The shell stays teal: its damage shows as marks on the panels.
  const drawn = useMemo(() => ({ ...tones, body: "ok" as Tone }), [tones]);
  const marks = useMemo(() => d?.parts.find((p) => p.id === "body")?.panels?.map((p) => ({ panel: p.panel, tone: p.tone })) ?? [], [d]);

  // Move the lines as the van turns, without re-rendering.
  const project = useCallback((points: Record<string, Projected>) => {
    const root = stage.current, box = frame.current;
    if (!root || !box) return;
    const r = root.getBoundingClientRect(), b = box.getBoundingClientRect();
    for (const [id, at] of Object.entries(points)) {
      const x = b.left - r.left + at.x, y = b.top - r.top + at.y;
      const dot = dots.current.get(id), wire = wires.current.get(id), label = labels.current.get(id);
      if (dot) { dot.setAttribute("cx", x.toFixed(1)); dot.setAttribute("cy", y.toFixed(1)); dot.style.opacity = at.behind ? "0.35" : "1"; }
      if (wire && label) {
        const l = label.getBoundingClientRect();
        const left = l.right - r.left < b.left - r.left + b.width / 2;
        const lx = left ? l.right - r.left : l.left - r.left, ly = l.top - r.top + l.height / 2;
        wire.setAttribute("points", `${lx.toFixed(1)},${ly.toFixed(1)} ${(lx + (left ? 26 : -26)).toFixed(1)},${ly.toFixed(1)} ${x.toFixed(1)},${y.toFixed(1)}`);
        wire.style.opacity = at.behind ? "0.3" : "0.8";
      }
    }
  }, []);
  const toFlat = useCallback(() => setUse3d(false), []);

  if (failed && !d) return null; // the rest of the page still shows every detail
  if (!d) return <div className="skeleton h-72 w-full rounded-card" role="status" aria-label="Loading the van view" />;
  const by = new Map(d.parts.map((p) => [p.id, p]));
  const part = picked ? by.get(picked) ?? null : null;
  const pick = (id: string) => setPicked((p) => (p === id ? null : id));
  const column = (ids: string[]) => (
    <div className="flex flex-col justify-between gap-2">
      {ids.map((id) => by.get(id)).filter((p): p is Part => !!p).map((p) => <Label key={p.id} part={p} on={picked === p.id} onPick={() => pick(p.id)} refOf={(el) => { if (el) labels.current.set(p.id, el); else labels.current.delete(p.id); }} />)}
    </div>
  );

  const attention = d.parts.filter((p) => p.tone !== "ok").length;
  return (
    <section style={DARK} className="overflow-hidden rounded-card border border-ink-700 bg-[radial-gradient(ellipse_at_center,#132b38_0%,#0b1720_70%)] text-mist-100" data-testid="van-view" data-mode={use3d ? "3d" : "flat"}>
      <header className="flex flex-wrap items-baseline gap-x-3 px-4 pt-4 sm:px-5">
        <h2 className="text-sm font-medium text-mist-300">{compact ? "Your van" : "Van view"}</h2>
        <span className={`text-xs ${attention ? "text-amber-400" : "text-teal-400"}`}>{attention ? `${attention} ${attention === 1 ? "part needs" : "parts need"} attention` : compact ? "Nothing reported" : "Nothing needs attention"}</span>
        {use3d && <span className="ml-auto text-xs text-mist-400">Drag to turn</span>}
      </header>
      <div ref={stage} className={`relative p-3 sm:p-4 ${wide ? "grid grid-cols-[13rem_minmax(0,1fr)_13rem] gap-4" : ""}`}>
        {wide && column(LEFT)}
        <div ref={frame} className={`relative ${wide ? "min-h-[26rem]" : compact ? "h-56" : "h-72"}`}>
          {use3d ? (
            <Guard onFail={toFlat}>
              <Suspense fallback={<div className="absolute inset-0 grid place-items-center text-xs text-mist-400" role="status">Loading 3D…</div>}>
                <VanScene size={d.size} electric={d.electric} tones={drawn} selected={picked} marks={marks} light={compact} onProject={project} onLost={toFlat} />
              </Suspense>
            </Guard>
          ) : <Flat size={d.size} electric={d.electric} tones={drawn} selected={picked} marks={marks} onProject={project} />}
        </div>
        {wide && column(RIGHT)}
        <svg className="pointer-events-none absolute inset-0 size-full" aria-hidden="true">
          {d.parts.map((p) => (wide || picked === p.id || p.tone !== "ok") && (
            <g key={p.id}>
              {wide && <polyline ref={(el) => { if (el) wires.current.set(p.id, el); else wires.current.delete(p.id); }} fill="none" stroke={picked === p.id ? "#f4f7f8" : HEX[p.tone]} strokeWidth={picked === p.id ? 1.6 : 1} />}
              <circle ref={(el) => { if (el) dots.current.set(p.id, el); else dots.current.delete(p.id); }} r={picked === p.id ? 5 : 3.5} fill={HEX[p.tone]} />
            </g>
          ))}
        </svg>
        {!wide && (
          <div className="mt-3 grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2 sm:grid-cols-3">
            {d.parts.map((p) => <Label key={p.id} part={p} on={picked === p.id} onPick={() => pick(p.id)} refOf={() => undefined} />)}
          </div>
        )}
      </div>
      {part && (
        <div className="border-t border-ink-700 px-4 py-4 sm:px-5" data-testid="part-detail">
          <p className="flex items-center gap-3 text-sm font-medium"><span className={TEXT[part.tone]}>{part.label}</span><button onClick={() => setPicked(null)} className="ml-auto min-h-11 min-w-11 rounded-full border border-ink-600 px-4 text-xs text-mist-300">Close</button></p>
          {part.lines.length === 0 && part.repairs.length === 0 && <p className="text-sm text-mist-400">Nothing recorded.</p>}
          <ul className="space-y-1 text-sm">{part.lines.map((l, i) => <li key={i} className={l.tone === "ok" ? "text-mist-300" : TEXT[l.tone]}>{l.text}</li>)}</ul>
          {part.repairs.map((r) => <p key={r.reference} className="mt-2 rounded-xl bg-ink-850 px-3 py-2 text-sm"><span className="font-mono text-xs text-mist-400">{r.reference}</span> {r.title}: {r.status === "booked" ? `booked${r.when ? ` for ${r.when}` : ""}${r.place ? `, ${r.place}` : ""}` : "waiting to be booked"}</p>)}
          {part.clipId && <img src={`/api/fleet/clips/${part.clipId}`} alt="Still from the load area camera" className="mt-3 max-h-48 rounded-lg" />}
          {part.id === "body" && !!part.panels?.length && <p className="mt-2 text-xs text-mist-400">Marks show the panel. The exact spot is not recorded.</p>}
        </div>
      )}
    </section>
  );
}
