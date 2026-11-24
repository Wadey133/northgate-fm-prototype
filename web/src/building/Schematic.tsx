import { useMemo, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode } from "react";

export interface Reading { metric: string; label: string; unit: string; value: number; at: string; state: "ok" | "warning" | "alarm" | "idle"; rule: string }
export interface OpenJob { id: string; reference: string; title: string; status: string; jobType: string; engineer: string | null; scheduledStart: string | null; via?: string | null }
export interface SNode {
  id: string; tag: string; name: string; type: string; system: string; grade: string; location: string; make: string; model: string;
  x: number; y: number; w: number; h: number; lane: string; readings: Reading[]; state: "ok" | "warning" | "alarm" | "idle"; fault: string | null; openJob: OpenJob | null;
}
export interface SEdge { id: string; from: string; to: string; medium: string; kind: "flow" | "return" | "feed"; path: string; tempC: number | null; flowing: boolean }
export interface Building {
  site: { id: string; name: string; type: string; customer: string; address: string };
  generatedAt: string; width: number; height: number; lanes: { lane: string; top: number; bottom: number }[]; nodes: SNode[]; edges: SEdge[];
  components: { id: string; tag: string; name: string; type: string; system: string; grade: string }[];
}

const LANE_LABEL: Record<string, string> = { heating: "Heating", cooling: "Chilled water", hotwater: "Hot water" };

/** Blue (cold) through slate to amber (hot): the colour of the water in the pipe. */
export function tempColour(t: number | null): string {
  if (t === null) return "var(--color-ink-600)";
  const stops: [number, [number, number, number]][] = [[6, [57, 135, 229]], [35, [138, 148, 163]], [75, [245, 181, 68]]];
  const c = Math.max(stops[0]![0], Math.min(stops[2]![0], t));
  const [a, b] = c <= stops[1]![0] ? [stops[0]!, stops[1]!] : [stops[1]!, stops[2]!];
  const f = (c - a[0]) / (b[0] - a[0]);
  const mix = a[1].map((v, i) => Math.round(v + (b[1][i]! - v) * f));
  return `rgb(${mix.join(",")})`;
}

function Icon({ type }: { type: string }) {
  const s = { fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  const paths: Record<string, ReactNode> = {
    boiler: <><rect x="3" y="2" width="14" height="16" rx="2" {...s} /><path d="M10 14c-2 0-3-1.4-3-3 0-2 3-3 3-6 1.5 1.5 3 3.2 3 5.6 0 2-1 3.4-3 3.4Z" {...s} /></>,
    chiller: <><rect x="2" y="3" width="16" height="14" rx="2" {...s} /><path d="M10 6v8M6.5 8l7 4M13.5 8l-7 4" {...s} /></>,
    pump: <><circle cx="10" cy="10" r="7" {...s} /><path d="m8 6.5 5 3.5-5 3.5Z" {...s} /></>,
    valve: <path d="M3 5v10l7-5 7 5V5l-7 5Z" {...s} />,
    heating_zone: <path d="M4 4v12M8 4v12M12 4v12M16 4v12M3 16h14" {...s} />,
    ahu: <><rect x="2" y="4" width="16" height="12" rx="2" {...s} /><circle cx="10" cy="10" r="3.2" {...s} /><path d="M10 6.8v6.4M6.8 10h6.4" {...s} /></>,
    water_heater: <><rect x="5" y="2" width="10" height="16" rx="5" {...s} /><path d="M8 8c1 1 3 1 4 0M8 12c1 1 3 1 4 0" {...s} /></>,
    dhw_outlet: <path d="M4 7h7a3 3 0 0 1 3 3v2M14 15v1M11 7V4M8 4h6" {...s} />,
    heat_exchanger: <path d="M5 3v14M9 3v14M13 3v14M3 6h4M11 14h6" {...s} />,
    pressurisation_unit: <><circle cx="10" cy="10" r="7" {...s} /><path d="m10 10 3.5-3" {...s} /></>,
  };
  return <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">{paths[type] ?? <circle cx="10" cy="10" r="6" {...s} />}</svg>;
}

const fmtValue = (r: Reading) => `${r.value.toFixed(r.metric === "system_pressure_bar" ? 2 : r.metric === "filter_dp_pa" ? 0 : 1)} ${r.unit}`;
const clock = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" }) : "");

/**
 * Live schematic generated from the site's assets and pipework. Pipes are coloured by water temperature and animate
 * while water flows. Components with an out-of-range reading pulse red. Pinch or drag to zoom and pan on a phone;
 * Ctrl or Cmd + scroll, or the buttons, on a laptop.
 */
export function Schematic({ b, onSelect, onRaise, selected }: { b: Building; onSelect: (n: SNode) => void; onRaise: (n: SNode) => void; selected: string | null }) {
  const full = useMemo(() => ({ x: 0, y: 0, w: b.width, h: b.height }), [b.width, b.height]);
  const [vb, setVb] = useState(full);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ dist: number; vb: typeof vb; mid: { x: number; y: number } } | null>(null);
  const moved = useRef(0);
  const svgRef = useRef<SVGSVGElement>(null);

  const toSvg = (clientX: number, clientY: number, box = vb) => {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: box.x + ((clientX - r.left) / r.width) * box.w, y: box.y + ((clientY - r.top) / r.height) * box.h };
  };
  const zoom = (factor: number, centre?: { x: number; y: number }) => {
    setVb((v) => {
      const w = Math.min(full.w * 1.2, Math.max(full.w / 6, v.w / factor));
      const h = w * (full.h / full.w);
      const c = centre ?? { x: v.x + v.w / 2, y: v.y + v.h / 2 };
      return { x: c.x - ((c.x - v.x) / v.w) * w, y: c.y - ((c.y - v.y) / v.h) * h, w, h };
    });
  };
  const down = (e: RPointerEvent<SVGSVGElement>) => {
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    moved.current = 0;
    if (pointers.current.size === 2) {
      const [a, c] = [...pointers.current.values()] as [{ x: number; y: number }, { x: number; y: number }];
      gesture.current = { dist: Math.hypot(a.x - c.x, a.y - c.y), vb, mid: toSvg((a.x + c.x) / 2, (a.y + c.y) / 2) };
    }
  };
  const move = (e: RPointerEvent<SVGSVGElement>) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2 && gesture.current) {
      const [a, c] = [...pointers.current.values()] as [{ x: number; y: number }, { x: number; y: number }];
      const g = gesture.current;
      const scale = Math.hypot(a.x - c.x, a.y - c.y) / g.dist;
      const w = Math.min(full.w * 1.2, Math.max(full.w / 6, g.vb.w / scale));
      const h = w * (full.h / full.w);
      setVb({ x: g.mid.x - ((g.mid.x - g.vb.x) / g.vb.w) * w, y: g.mid.y - ((g.mid.y - g.vb.y) / g.vb.h) * h, w, h });
      moved.current += 10;
    } else if (pointers.current.size === 1 && (e.pointerType !== "mouse" || e.buttons === 1)) {
      const r = svgRef.current!.getBoundingClientRect();
      const dx = ((e.clientX - prev.x) / r.width) * vb.w, dy = ((e.clientY - prev.y) / r.height) * vb.h;
      moved.current += Math.abs(e.clientX - prev.x) + Math.abs(e.clientY - prev.y);
      if (vb.w < full.w || e.pointerType !== "mouse") setVb((v) => ({ ...v, x: v.x - dx, y: v.y - dy }));
    }
  };
  const up = (e: RPointerEvent<SVGSVGElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) gesture.current = null;
  };
  const tap = (fn: () => void) => () => { if (moved.current < 8) fn(); };

  return (
    <div className="relative overflow-hidden rounded-card border border-ink-700/60 bg-ink-900" data-testid="schematic">
      <svg ref={svgRef} viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`} className="block h-auto w-full touch-none select-none" style={{ aspectRatio: `${b.width} / ${b.height}` }}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={up}
        onWheel={(e) => { if (e.ctrlKey || e.metaKey) { e.preventDefault(); zoom(e.deltaY < 0 ? 1.15 : 1 / 1.15, toSvg(e.clientX, e.clientY)); } }}
        role="img" aria-label={`Live schematic of ${b.site.name}`}>
        <defs>
          <pattern id="sgrid" width="24" height="24" patternUnits="userSpaceOnUse"><path d="M24 0H0V24" fill="none" stroke="var(--color-ink-850)" strokeWidth="1" /></pattern>
        </defs>
        <rect x={-b.width} y={-b.height} width={b.width * 3} height={b.height * 3} fill="url(#sgrid)" />
        {b.lanes.map((l) => (
          <text key={l.lane} x={10} y={l.top - 8} className="fill-mist-400 text-[11px] font-medium uppercase tracking-wider">{LANE_LABEL[l.lane] ?? l.lane}</text>
        ))}
        {b.edges.map((e) => (
          <g key={e.id} data-medium={e.medium}>
            <path d={e.path} fill="none" stroke={tempColour(e.tempC)} strokeWidth={e.kind === "flow" ? 5 : 2.5} strokeOpacity={e.kind === "flow" ? 0.95 : 0.55}
              strokeDasharray={e.kind === "return" ? "6 5" : undefined} strokeLinejoin="round" strokeLinecap="round">
              <title>{`${e.medium.replace(/_/g, " ")}${e.tempC !== null ? `: about ${e.tempC} °C` : ""}${e.flowing ? "" : " (no flow)"}`}</title>
            </path>
            {e.kind === "flow" && e.flowing && (
              <path d={e.path} fill="none" stroke="var(--color-mist-100)" strokeOpacity={0.55} strokeWidth={2} strokeDasharray="3 13" strokeLinecap="round"
                style={{ animation: `flow ${Math.max(0.6, 2.4 - (e.tempC ?? 20) / 50)}s linear infinite` }} />
            )}
          </g>
        ))}
        {b.nodes.map((n) => {
          const stroke = n.state === "alarm" ? "var(--color-rose-400)" : n.state === "warning" ? "var(--color-amber-400)" : selected === n.id ? "var(--color-teal-400)" : "var(--color-ink-600)";
          const shown = n.readings.slice(0, 2);
          const action = n.openJob || n.state === "alarm" || n.state === "warning";
          return (
            <g key={n.id} transform={`translate(${n.x},${n.y})`} data-tag={n.tag} data-state={n.state} className="cursor-pointer" onClick={tap(() => onSelect(n))}>
              <rect width={n.w} height={n.h} rx={14} fill="var(--color-ink-900)" stroke={stroke} strokeWidth={n.state === "alarm" ? 2.5 : 1.5}
                style={n.state === "alarm" ? { animation: "alarm-pulse 1.6s ease-in-out infinite" } : undefined} />
              <g transform="translate(12,11)" className={n.state === "alarm" ? "text-rose-400" : n.state === "warning" ? "text-amber-400" : "text-teal-400"}><Icon type={n.type} /></g>
              <text x={38} y={21} className="fill-mist-100 text-[13px] font-semibold">{n.tag}</text>
              <text x={38 + n.tag.length * 8.5} y={21} className="fill-mist-400 text-[11px]">{n.name.length > 20 - n.tag.length ? `${n.name.slice(0, 19 - n.tag.length)}…` : n.name}</text>
              {shown.map((r, i) => (
                <text key={r.metric} x={12} y={42 + i * 15} className={`text-[11.5px] ${r.state === "alarm" ? "fill-rose-400 font-semibold" : r.state === "warning" ? "fill-amber-400" : "fill-mist-300"}`}>
                  {r.label.replace(" temperature", " temp")}: {fmtValue(r)}
                </text>
              ))}
              {!shown.length && <text x={12} y={44} className="fill-mist-400 text-[11px]">Grade {n.grade} · {n.location}</text>}
              {action && (
                n.openJob ? (
                  <g transform={`translate(10,${n.h - 6})`}>
                    <rect x={0} y={-14} width={n.w - 20} height={20} rx={10} fill="var(--color-ink-800)" />
                    <text x={10} y={0} className="fill-teal-400 text-[10.5px] font-medium">{n.openJob.reference}{n.openJob.engineer ? ` · ${n.openJob.engineer.split(" ")[0]}` : " · unallocated"}{n.openJob.scheduledStart ? ` ${clock(n.openJob.scheduledStart)}` : ""}{n.openJob.via ? ` (via ${n.openJob.via})` : ""}</text>
                  </g>
                ) : (
                  <g transform={`translate(${n.w - 92},${n.h - 6})`} role="button" aria-label={`Raise job for ${n.tag}`} onClick={(e) => { e.stopPropagation(); tap(() => onRaise(n))(); }} data-raise={n.tag}>
                    <rect x={0} y={-16} width={84} height={22} rx={11} fill="var(--color-rose-400)" fillOpacity={n.state === "alarm" ? 1 : 0.0} stroke="var(--color-rose-400)" />
                    <text x={42} y={-1} textAnchor="middle" className={`text-[11px] font-semibold ${n.state === "alarm" ? "fill-ink-950" : "fill-rose-400"}`}>Raise job</text>
                  </g>
                )
              )}
            </g>
          );
        })}
      </svg>
      <div className="flex items-center justify-end gap-1.5 border-t border-ink-800 px-3 py-2">
        <span className="mr-auto hidden items-center gap-2 text-[11px] text-mist-400 sm:flex">
          <span className="h-1.5 w-16 rounded-full" style={{ background: `linear-gradient(90deg, ${tempColour(6)}, ${tempColour(35)}, ${tempColour(75)})` }} /> 6 °C to 75 °C · dashed = return
        </span>
        {[["−", () => zoom(1 / 1.3)], ["+", () => zoom(1.3)], ["Fit", () => setVb(full)]].map(([l, fn]) => (
          <button key={l as string} onClick={fn as () => void} className="grid min-h-11 min-w-11 place-items-center rounded-xl border border-ink-700 bg-ink-950/90 px-2 text-sm text-mist-200" aria-label={l === "Fit" ? "Fit to screen" : l === "+" ? "Zoom in" : "Zoom out"}>{l as string}</button>
        ))}
      </div>
    </div>
  );
}
