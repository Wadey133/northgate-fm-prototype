// Deterministic helpers for the seed: a seeded RNG, UUIDs, geography and Europe/London time handling.

export class Rng {
  private state: number;
  constructor(seed: number) {
    this.state = seed >>> 0;
  }
  /** mulberry32: fast, deterministic, good enough for synthetic data. */
  next(): number {
    let t = (this.state = (this.state + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(min: number, max: number): number {
    return Math.floor(this.next() * (max - min + 1)) + min;
  }
  float(min: number, max: number): number {
    return this.next() * (max - min) + min;
  }
  chance(p: number): boolean {
    return this.next() < p;
  }
  pick<T>(items: readonly T[]): T {
    if (items.length === 0) throw new Error("pick from empty list");
    return items[Math.floor(this.next() * items.length)] as T;
  }
  /** Approximately normal (sum of uniforms). */
  normal(mean = 0, sd = 1): number {
    let s = 0;
    for (let i = 0; i < 6; i++) s += this.next();
    return mean + (s - 3) * sd * Math.SQRT2;
  }
  uuid(): string {
    const hex: string[] = [];
    for (let i = 0; i < 16; i++) hex.push(this.int(0, 255).toString(16).padStart(2, "0"));
    hex[6] = (((parseInt(hex[6] as string, 16) & 0x0f) | 0x40) >>> 0).toString(16).padStart(2, "0");
    hex[8] = (((parseInt(hex[8] as string, 16) & 0x3f) | 0x80) >>> 0).toString(16).padStart(2, "0");
    const h = hex.join("");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }
  hex(len: number): string {
    let s = "";
    for (let i = 0; i < len; i++) s += this.int(0, 15).toString(16);
    return s;
  }
}

export function must<T>(value: T | undefined | null, what: string): T {
  if (value === undefined || value === null) throw new Error(`Seed data missing: ${what}`);
  return value;
}

// ---------- geography ----------

export interface LatLng {
  lat: number;
  lng: number;
}

export function distanceKm(a: LatLng, b: LatLng): number {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

/** Move a point by metres north and east. */
export function offset(p: LatLng, northM: number, eastM: number): LatLng {
  return {
    lat: p.lat + northM / 111_320,
    lng: p.lng + eastM / (111_320 * Math.cos((p.lat * Math.PI) / 180)),
  };
}

export function jitter(rng: Rng, p: LatLng, metres: number): LatLng {
  return offset(p, rng.float(-metres, metres), rng.float(-metres, metres));
}

export const coord = (n: number): string => n.toFixed(6);
export const money = (n: number): string => n.toFixed(2);
export const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

// ---------- time (Europe/London) ----------

const londonFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function londonParts(d: Date): { y: number; m: number; d: number; h: number; min: number; s: number } {
  const parts = Object.fromEntries(londonFmt.formatToParts(d).map((p) => [p.type, p.value]));
  return {
    y: Number(parts.year),
    m: Number(parts.month),
    d: Number(parts.day),
    h: Number(parts.hour),
    min: Number(parts.minute),
    s: Number(parts.second),
  };
}

/** A calendar day, held as UTC midnight, used only for date arithmetic. */
export type Day = number; // days since 1970-01-01

export function dayFromIso(iso: string): Day {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return Math.round(Date.UTC(y, m - 1, d) / 86_400_000);
}

export function isoFromDay(day: Day): string {
  return new Date(day * 86_400_000).toISOString().slice(0, 10);
}

export function todayInLondon(): Day {
  const p = londonParts(new Date());
  return dayFromIso(`${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`);
}

/** 0 = Sunday ... 6 = Saturday */
export function weekday(day: Day): number {
  return new Date(day * 86_400_000).getUTCDay();
}

export function isWorkingDay(day: Day): boolean {
  const w = weekday(day);
  return w !== 0 && w !== 6;
}

/** The instant at a London wall-clock time on a given day (handles GMT/BST). */
export function londonInstant(day: Day, minutesOfDay: number): Date {
  const guess = day * 86_400_000 + minutesOfDay * 60_000;
  const p = londonParts(new Date(guess));
  const shown = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s);
  return new Date(guess - (shown - guess));
}

export function addMinutes(d: Date, minutes: number): Date {
  return new Date(d.getTime() + minutes * 60_000);
}

export function dayOfYear(day: Day): number {
  const iso = isoFromDay(day);
  const start = dayFromIso(`${iso.slice(0, 4)}-01-01`);
  return day - start + 1;
}
