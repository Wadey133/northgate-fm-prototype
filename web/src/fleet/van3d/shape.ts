// Our own made-up van, as lines (metres). One shape, scaled to four sizes; the 3D scene and the flat drawing both draw it.
// x runs forward, y up, z to the driver's side (UK offside is +z, nearside is -z). The middle of the van is the origin.
export type Size = "small" | "medium" | "long" | "large";
export type Point = [number, number, number];
/** A group of line segments drawn in one colour. part is the callout it belongs to, when it has one. */
export interface Group { part: string | null; faint?: boolean; segments: [Point, Point][] }
export interface VanShape { length: number; height: number; half: number; profile: [number, number][]; groups: Group[]; anchors: Record<string, Point>; panels: Record<string, Point>; wheelRadius: number }

const SIZES: Record<Size, { length: number; height: number; half: number }> = {
  small: { length: 4.5, height: 1.85, half: 0.92 },
  medium: { length: 5.4, height: 2.0, half: 1.0 },
  long: { length: 5.95, height: 2.15, half: 1.02 },
  large: { length: 6.2, height: 2.6, half: 1.05 },
};
const WHEEL = 0.36;
const CENTRE = 1.0; // the height the drawing turns about

export function vanShape(size: Size, electric: boolean): VanShape {
  const { length, height, half } = SIZES[size];
  const f = length / 2, b = -length / 2;
  const front = f - 0.92, rear = b + 1.0; // axles
  const belt = 1.22; // bottom of the windows
  const pillar = f - 1.62; // top of the windscreen
  const bulkhead = f - 2.05; // behind the seats
  const y = (v: number) => v - CENTRE;
  const p = (x: number, yy: number, z: number): Point => [x, y(yy), z];

  const profile: [number, number][] = [
    [b + 0.02, 0.36], [b, 0.9], [b + 0.05, height - 0.12], [b + 0.18, height], [pillar, height], [pillar + 0.16, height - 0.06],
    [f - 0.72, belt], [f - 0.14, 1.02], [f - 0.02, 0.8], [f, 0.5], [f - 0.08, 0.3],
  ];
  const groups: Group[] = [];
  const add = (part: string | null, segments: [Point, Point][], faint = false) => groups.push({ part, segments, faint });
  const line = (pts: Point[], closed = false): [Point, Point][] => {
    const out: [Point, Point][] = [];
    for (let i = 0; i + 1 < pts.length; i++) out.push([pts[i]!, pts[i + 1]!]);
    if (closed && pts.length > 2) out.push([pts[pts.length - 1]!, pts[0]!]);
    return out;
  };
  const both = (pts: [number, number][], closed = false) => [...line(pts.map(([x, yy]) => p(x, yy, half)), closed), ...line(pts.map(([x, yy]) => p(x, yy, -half)), closed)];

  // ------------------------------------------------------------ shell: the two sides and the bars between them
  add("body", [...both(profile, true), ...profile.map(([x, yy]): [Point, Point] => [p(x, yy, -half), p(x, yy, half)])]);
  // Ribs along the load bay: faint, they give the wireframe its depth.
  const ribs: [Point, Point][] = [];
  for (let x = b + 0.55; x < bulkhead - 0.1; x += 0.55) ribs.push(...line([p(x, 0.4, -half), p(x, height, -half), p(x, height, half), p(x, 0.4, half)], true));
  ribs.push(...both([[b + 0.03, 0.82], [f - 0.02, 0.82]]));
  add(null, ribs, true);

  // ------------------------------------------------------------ cab: windscreen, side windows, doors, seats
  add("cab", [
    ...line([p(pillar + 0.18, height - 0.1, -half + 0.12), p(f - 0.76, belt + 0.04, -half + 0.08), p(f - 0.76, belt + 0.04, half - 0.08), p(pillar + 0.18, height - 0.1, half - 0.12)], true),
    ...both([[bulkhead + 0.08, belt], [bulkhead + 0.08, height - 0.22], [pillar - 0.02, height - 0.22], [f - 0.86, belt]], true),
    ...both([[bulkhead, 0.42], [bulkhead, height - 0.14]]),
    ...both([[f - 0.8, belt], [f - 0.86, 0.95]]),
    ...[-0.42, 0.42].flatMap((z) => line([p(bulkhead + 0.62, 0.78, z - 0.22), p(bulkhead + 0.2, 0.78, z - 0.22), p(bulkhead + 0.08, 1.5, z - 0.22), p(bulkhead + 0.08, 1.5, z + 0.22), p(bulkhead + 0.2, 0.78, z + 0.22), p(bulkhead + 0.62, 0.78, z + 0.22)], true)),
    ...[-1, 1].flatMap((s) => line([p(f - 0.95, belt + 0.06, s * half), p(f - 0.92, belt + 0.06, s * (half + 0.2)), p(f - 0.92, belt + 0.32, s * (half + 0.2)), p(f - 0.95, belt + 0.32, s * half)])), // mirrors
  ]);
  add("dashboard", [
    ...line([p(f - 0.86, 1.1, -half + 0.12), p(f - 0.98, 1.2, -half + 0.12), p(f - 0.98, 1.2, half - 0.12), p(f - 0.86, 1.1, half - 0.12)], true),
    ...line(circle(16, 0.19).map(([c, s]) => p(f - 1.12 + c * 0.25, 1.16 + c, 0.42 + s)), true), // steering wheel
    ...line([p(f - 0.98, 1.21, -0.1), p(f - 1.0, 1.4, -0.1), p(f - 1.0, 1.4, 0.18), p(f - 0.98, 1.21, 0.18)], true), // tablet
  ]);

  // ------------------------------------------------------------ front and sides
  add(null, [
    ...line([p(f - 0.005, 0.62, -0.5), p(f - 0.015, 0.8, -0.5), p(f - 0.015, 0.8, 0.5), p(f - 0.005, 0.62, 0.5)], true), // grille
    ...[-1, 1].flatMap((s) => line([p(f - 0.03, 0.72, s * 0.62), p(f - 0.06, 0.92, s * 0.62), p(f - 0.16, 0.95, s * (half - 0.02)), p(f - 0.1, 0.74, s * (half - 0.02))], true)), // headlights
    ...line([p(bulkhead - 0.12, 0.46, -half), p(bulkhead - 0.12, height - 0.3, -half), p(bulkhead - 1.2, height - 0.3, -half), p(bulkhead - 1.2, 0.46, -half)], true), // sliding door, nearside
    ...[-1, 1].flatMap((s) => line([p(b + 0.02, 0.6, s * (half - 0.04)), p(b + 0.04, 1.1, s * (half - 0.04)), p(b + 0.04, 1.1, s * (half - 0.16)), p(b + 0.02, 0.6, s * (half - 0.16))], true)), // rear lamps
  ]);

  // ------------------------------------------------------------ rear doors
  add("doors", [
    ...line([p(b, 0.46, -half + 0.2), p(b + 0.03, height - 0.24, -half + 0.2), p(b + 0.03, height - 0.24, half - 0.2), p(b, 0.46, half - 0.2)], true),
    ...line([p(b, 0.46, 0), p(b + 0.03, height - 0.24, 0)]),
    ...line([p(b - 0.01, 1.05, 0.06), p(b - 0.01, 1.05, 0.24)]),
  ]);

  // ------------------------------------------------------------ load area: floor and racking
  const load: [Point, Point][] = [];
  const bay: [number, number] = [b + 0.3, bulkhead - 0.2];
  load.push(...line([p(bay[0], 0.56, -half + 0.14), p(bay[1], 0.56, -half + 0.14), p(bay[1], 0.56, half - 0.14), p(bay[0], 0.56, half - 0.14)], true));
  for (const z of [half - 0.14, half - 0.5]) for (const yy of [0.9, 1.25, 1.6]) if (yy < height - 0.25) load.push([p(bay[0], yy, z), p(bay[1] - 0.2, yy, z)]);
  for (let x = bay[0]; x <= bay[1] - 0.2; x += 0.5) load.push([p(x, 0.56, half - 0.14), p(x, Math.min(1.6, height - 0.3), half - 0.14)], [p(x, 0.56, half - 0.5), p(x, Math.min(1.6, height - 0.3), half - 0.5)]);
  add("load", load);

  // ------------------------------------------------------------ battery under the floor, or a fuel tank
  const box = (x1: number, x2: number, y1: number, y2: number, z1: number, z2: number): [Point, Point][] => [
    ...line([p(x1, y1, z1), p(x2, y1, z1), p(x2, y1, z2), p(x1, y1, z2)], true), ...line([p(x1, y2, z1), p(x2, y2, z1), p(x2, y2, z2), p(x1, y2, z2)], true),
    [p(x1, y1, z1), p(x1, y2, z1)], [p(x2, y1, z1), p(x2, y2, z1)], [p(x2, y1, z2), p(x2, y2, z2)], [p(x1, y1, z2), p(x1, y2, z2)],
  ];
  if (electric) {
    const cells = box(rear + 0.5, front - 0.5, 0.28, 0.46, -half + 0.25, half - 0.25);
    for (let i = 1; i < 6; i++) { const x = rear + 0.5 + ((front - rear - 1) * i) / 6; cells.push([p(x, 0.46, -half + 0.25), p(x, 0.46, half - 0.25)]); }
    add("energy", cells);
  } else {
    add("energy", box(bulkhead - 0.9, bulkhead, 0.28, 0.54, -half + 0.08, -0.25));
  }

  // ------------------------------------------------------------ wheels
  for (const [key, x, s] of [["tyre_fl", front, -1], ["tyre_fr", front, 1], ["tyre_rl", rear, -1], ["tyre_rr", rear, 1]] as const) {
    const ring = (r: number, z: number) => line(circle(28, r).map(([c, sn]) => p(x + c, WHEEL + sn, z)), true);
    const out = s * (half + 0.02), inn = s * (half - 0.2);
    add(key, [...ring(WHEEL, out), ...ring(WHEEL, inn), ...ring(0.21, out), ...circle(5, 1).map(([c, sn]): [Point, Point] => [p(x + c * 0.06, WHEEL + sn * 0.06, out), p(x + c * 0.21, WHEEL + sn * 0.21, out)]),
      ...circle(10, WHEEL).map(([c, sn]): [Point, Point] => [p(x + c, WHEEL + sn, out), p(x + c, WHEEL + sn, inn)])]);
  }

  return {
    length, height, half, profile: profile.map(([x, yy]) => [x, y(yy)]), groups, wheelRadius: WHEEL,
    anchors: {
      tyre_fl: p(front, WHEEL, -half - 0.02), tyre_fr: p(front, WHEEL, half + 0.02), tyre_rl: p(rear, WHEEL, -half - 0.02), tyre_rr: p(rear, WHEEL, half + 0.02),
      energy: electric ? p((front + rear) / 2, 0.37, 0) : p(bulkhead - 0.45, 0.42, -half + 0.1), dashboard: p(f - 0.98, 1.22, 0), cab: p(bulkhead + 0.25, 1.4, 0.42),
      load: p((bay[0] + bay[1]) / 2, 1.1, 0.1), doors: p(b, 1.1, 0.12), body: p(bulkhead - 0.6, height, 0),
    },
    panels: { front: p(f - 0.02, 0.85, 0), rear: p(b, 1.35, -0.3), nearside: p(bulkhead - 0.7, 1.15, -half), offside: p(bulkhead - 0.7, 1.15, half), roof: p((b + pillar) / 2, height, 0) },
  };
}

/** Points round a circle of radius r: [along, up]. */
function circle(n: number, r: number): [number, number][] {
  return Array.from({ length: n }, (_, i) => [Math.cos((i / n) * Math.PI * 2) * r, Math.sin((i / n) * Math.PI * 2) * r]);
}

/** The fixed view of the flat drawing: from the front nearside, a little above. Returns [x, y] in metres, y down. */
export function flat([x, y, z]: Point, yaw = -0.62, pitch = 0.3): [number, number] {
  // Nearside (-z) towards the viewer.
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const rx = x * c - z * s, rz = x * s + z * c;
  return [-rx, -(y * Math.cos(pitch)) - rz * Math.sin(pitch)];
}
