// Lays out a site's schematic from its assets and pipework, with no per-site drawing:
// columns by role (sources > pumps > valves and cylinders > zones, air handling and outlets),
// lanes by circuit (heating, chilled water, hot water). Flow pipes are elbows; returns run along a rail below.

export interface SNode { id: string; tag: string; type: string }
export interface SEdge { id: string; from: string; to: string; medium: string }
export interface Placed { id: string; x: number; y: number; w: number; h: number; lane: Lane; col: number }
export interface Routed { id: string; from: string; to: string; medium: string; kind: "flow" | "return" | "feed"; path: string }
type Lane = "heating" | "cooling" | "hotwater";

export const NODE_W = 184;
export const NODE_H = 78;
const COL_GAP = 96;
const ROW_GAP = 26;
const LANE_GAP = 74;
const MARGIN = 28;

const COLUMN: Record<string, number> = {
  pressurisation_unit: 0, boiler: 0, chiller: 0,
  pump: 1,
  valve: 2, water_heater: 2, heat_exchanger: 2,
  heating_zone: 3, ahu: 3, dhw_outlet: 3,
};
const LANE_ORDER: Lane[] = ["heating", "cooling", "hotwater"];
const RETURN = new Set(["heating_return", "chilled_water_return", "dhw_primary_return"]);

export function layoutSchematic(nodes: SNode[], edges: SEdge[]) {
  const drawable = nodes.filter((n) => n.type in COLUMN);
  const ids = new Set(drawable.map((n) => n.id));
  const pipes = edges.filter((e) => ids.has(e.from) && ids.has(e.to));
  const chilledInto = new Set(pipes.filter((e) => e.medium === "chilled_water_flow").map((e) => e.to));
  const laneOf = (n: SNode): Lane => {
    if (n.type === "chiller") return "cooling";
    if (n.type === "pump" && chilledInto.has(n.id) && pipes.some((e) => e.to === n.id && e.medium === "chilled_water_flow")) return "cooling";
    if (n.type === "water_heater" || n.type === "dhw_outlet") return "hotwater";
    return "heating";
  };

  // Per lane and column, the nodes in tag order; a lane's height is its busiest column.
  const cells = new Map<string, SNode[]>();
  for (const n of drawable) {
    const key = `${laneOf(n)}:${COLUMN[n.type]}`;
    cells.set(key, [...(cells.get(key) ?? []), n].sort((a, b) => a.tag.localeCompare(b.tag, "en", { numeric: true })));
  }
  const lanes = LANE_ORDER.filter((l) => drawable.some((n) => laneOf(n) === l));
  const rowsIn = (l: Lane) => Math.max(...[0, 1, 2, 3].map((c) => cells.get(`${l}:${c}`)?.length ?? 0));

  const placed = new Map<string, Placed>();
  let top = MARGIN;
  const laneTops: Record<string, { top: number; bottom: number }> = {};
  for (const lane of lanes) {
    const rows = rowsIn(lane);
    const height = rows * NODE_H + (rows - 1) * ROW_GAP;
    for (let col = 0; col < 4; col++) {
      const list = cells.get(`${lane}:${col}`) ?? [];
      const used = list.length * NODE_H + Math.max(0, list.length - 1) * ROW_GAP;
      list.forEach((n, i) => {
        placed.set(n.id, { id: n.id, x: MARGIN + col * (NODE_W + COL_GAP), y: top + (height - used) / 2 + i * (NODE_H + ROW_GAP), w: NODE_W, h: NODE_H, lane, col });
      });
    }
    laneTops[lane] = { top, bottom: top + height };
    top += height + LANE_GAP;
  }
  const width = MARGIN * 2 + 4 * NODE_W + 3 * COL_GAP;
  const height = top - LANE_GAP + MARGIN + 20;

  const routed: Routed[] = [];
  const returnSlots = new Map<string, number>();
  for (const e of pipes) {
    const a = placed.get(e.from)!;
    const b = placed.get(e.to)!;
    if (e.medium === "cold_feed") {
      routed.push({ id: e.id, from: e.from, to: e.to, medium: e.medium, kind: "feed", path: `M${a.x + a.w / 2},${a.y + a.h} V${b.y}` });
      continue;
    }
    if (RETURN.has(e.medium) || b.col < a.col) {
      // Returns run from the bottom of the consumer, along a rail under the lane, up into the bottom of the source.
      const slot = returnSlots.get(a.lane) ?? 0;
      returnSlots.set(a.lane, slot + 1);
      const rail = laneTops[a.lane]!.bottom + 14 + slot * 7;
      const x1 = a.x + a.w / 2 + 12, x2 = b.x + b.w / 2 - 12;
      routed.push({ id: e.id, from: e.from, to: e.to, medium: e.medium, kind: "return", path: `M${x1},${a.y + a.h} V${rail} H${x2} V${b.y + b.h}` });
      continue;
    }
    const x1 = a.x + a.w, y1 = a.y + a.h / 2, x2 = b.x, y2 = b.y + b.h / 2;
    const mid = x1 + (x2 - x1) / 2;
    routed.push({ id: e.id, from: e.from, to: e.to, medium: e.medium, kind: "flow", path: y1 === y2 ? `M${x1},${y1} H${x2}` : `M${x1},${y1} H${mid} V${y2} H${x2}` });
  }
  return { placed, routed, width, height, lanes: lanes.map((l) => ({ lane: l, ...laneTops[l]! })) };
}
