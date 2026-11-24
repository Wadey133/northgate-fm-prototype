// Building health score: a transparent heuristic, not a trained model. Every weight and rule is here and is
// described in docs/mocked-features.md. Score out of 100 per site, made of five system scores, each made of up to
// five inputs; inputs that don't apply to a system are left out and the rest re-weighted.
import type pg from "pg";
import { CERTIFICATES } from "../seed/reference.js";
import { METRIC_UNITS } from "../engineer/journey.js";
import { evaluate, type ReadingState } from "./thresholds.js";

export const SYSTEMS = ["heating", "water_hygiene", "electrical", "fire", "fabric"] as const;
export type System = (typeof SYSTEMS)[number];
export const SYSTEM_LABEL: Record<System, string> = { heating: "Heating and cooling", water_hygiene: "Water hygiene", electrical: "Electrical", fire: "Fire safety", fabric: "Building fabric" };
export const SYSTEM_WEIGHT: Record<System, number> = { heating: 0.3, water_hygiene: 0.25, fire: 0.2, electrical: 0.15, fabric: 0.1 };
export const INPUT_WEIGHT = { condition: 0.35, planned: 0.2, repeats: 0.15, compliance: 0.2, anomalies: 0.1 } as const;
type Input = keyof typeof INPUT_WEIGHT;
const GRADE_POINTS: Record<string, number> = { A: 100, B: 75, C: 45, D: 15 };
const CERT_LABEL: Record<string, string> = {
  gas_safety: "Gas safety inspection", fgas_leak_check: "F-Gas leak check", legionella_risk_assessment: "Legionella risk assessment",
  eicr: "Electrical installation condition report (EICR)", emergency_lighting_test: "Emergency lighting annual test",
  fire_alarm_service: "Fire alarm service", fire_risk_assessment: "Fire risk assessment", asbestos_survey: "Asbestos re-inspection",
};
const DAY = 86_400_000;

interface Asset { id: string; tag: string; name: string; asset_type: string; system: System; asset_class: string; condition_grade: string; install_date: string; expected_life_years: number; replacement_cost: string }
interface Planned { asset_id: string; scheduled_start: Date; completed_at: Date | null; status: string }
interface Visit { asset_id: string; completed_at: Date; is_repeat_visit: boolean }
interface Cert { cert_type: string; system: System; issued_on: string; expires_on: string }
interface Reading { asset_id: string; metric: string; value: string; recorded_at: Date }
interface OpenJob { asset_id: string; reference: string; engineer: string | null; scheduled_start: Date | null }

export interface InputScore { score: number | null; detail: string }
export interface SystemScore { system: System; label: string; score: number; inputs: Record<Input, InputScore> }

function scoreAt(at: Date, sys: System, d: Data, current: boolean): SystemScore {
  const assets = d.assets.filter((a) => a.system === sys);
  const ids = new Set(assets.map((a) => a.id));
  const yearAgo = new Date(at.getTime() - 365 * DAY);
  const inputs = {} as Record<Input, InputScore>;

  const graded = assets.filter((a) => a.asset_class !== "distribution" || a.asset_type === "heating_zone");
  const cond = graded.length ? graded.reduce((s, a) => s + (GRADE_POINTS[a.condition_grade] ?? 50), 0) / graded.length : null;
  const grades = ["A", "B", "C", "D"].map((g) => `${graded.filter((a) => a.condition_grade === g).length}${g}`).join(" ");
  inputs.condition = { score: cond, detail: `${graded.length} components graded ${grades}` };

  const due = d.planned.filter((p) => ids.has(p.asset_id) && p.scheduled_start <= at && p.scheduled_start > yearAgo && p.scheduled_start.getTime() < at.getTime() - 14 * DAY);
  const onTime = due.filter((p) => p.completed_at && p.completed_at.getTime() <= p.scheduled_start.getTime() + 14 * DAY);
  inputs.planned = due.length
    ? { score: (100 * onTime.length) / due.length, detail: `${onTime.length} of ${due.length} planned visits done within 14 days of their date` }
    : { score: null, detail: "No planned maintenance visits for this system (covered by inspections)" };

  const reactiveAssets = assets.some((a) => a.asset_class !== "building");
  const repeats = d.visits.filter((v) => ids.has(v.asset_id) && v.is_repeat_visit && v.completed_at <= at && v.completed_at > yearAgo).length;
  inputs.repeats = reactiveAssets
    ? { score: Math.max(0, 100 - 20 * repeats), detail: `${repeats} repeat reactive visit${repeats === 1 ? "" : "s"} in 12 months` }
    : { score: null, detail: "No reactive maintenance on these components" };

  // Certificates the site needs (F-Gas only where there is a chiller); a missing one counts as not in date.
  const types = CERTIFICATES.filter((c) => c.system === sys && (!c.needs || d.assets.some((x) => x.asset_type === c.needs))).map((c) => c.type);
  if (types.length) {
    const parts: number[] = types.map((t) => {
      const valid = d.certs.filter((c) => c.cert_type === t && new Date(c.issued_on) <= at).sort((a, b) => b.expires_on.localeCompare(a.expires_on))[0];
      if (!valid || new Date(valid.expires_on).getTime() + DAY <= at.getTime()) return 0;
      return new Date(valid.expires_on).getTime() - at.getTime() < 30 * DAY ? 60 : 100;
    });
    const ok = parts.filter((p) => p === 100).length;
    inputs.compliance = { score: parts.reduce((s, p) => s + p, 0) / parts.length, detail: `${ok} of ${types.length} certificates in date${parts.includes(60) ? ", some due within 30 days" : ""}${parts.includes(0) ? ", some expired" : ""}` };
  } else inputs.compliance = { score: null, detail: "No certificates apply" };

  const sensored = assets.some((a) => d.readingsByAsset.has(a.id));
  if (sensored) {
    const recentAlerts = d.alerts.filter((x) => ids.has(x.asset_id) && x.raised_at <= at && x.raised_at.getTime() > at.getTime() - 90 * DAY).length;
    let penalty = recentAlerts * 8;
    let live = "";
    if (current) {
      const states = assets.flatMap((a) => d.states.get(a.id) ?? []);
      const alarms = states.filter((s) => s === "alarm").length, warnings = states.filter((s) => s === "warning").length;
      penalty += alarms * 35 + warnings * 12;
      live = `; now ${alarms} out of range, ${warnings} to watch`;
    }
    inputs.anomalies = { score: Math.max(0, 100 - penalty), detail: `${recentAlerts} sensor alert${recentAlerts === 1 ? "" : "s"} in 90 days${live}` };
  } else inputs.anomalies = { score: null, detail: "No sensors on this system" };

  let wsum = 0, total = 0;
  for (const k of Object.keys(INPUT_WEIGHT) as Input[]) {
    const s = inputs[k].score;
    if (s === null) continue;
    wsum += INPUT_WEIGHT[k];
    total += INPUT_WEIGHT[k] * s;
  }
  return { system: sys, label: SYSTEM_LABEL[sys], score: Math.round(wsum ? total / wsum : 0), inputs };
}

interface Data {
  assets: Asset[]; planned: Planned[]; visits: Visit[]; certs: Cert[]; alerts: { asset_id: string; raised_at: Date }[];
  readingsByAsset: Map<string, Reading[]>; states: Map<string, ReadingState[]>; openJobs: OpenJob[]; causeOf: Map<string, string>;
  rates: { hourly: number; callout: number }; spend: { planned: number; reactive: number };
}

async function load(db: pg.Pool, siteId: string): Promise<Data> {
  const [assets, planned, visits, certs, alerts, readings, openJobs, rates, spend, faults] = await Promise.all([
    db.query<Asset>("SELECT id, tag, name, asset_type, system, asset_class, condition_grade, install_date::text, expected_life_years, replacement_cost FROM fm.assets WHERE site_id = $1 ORDER BY tag", [siteId]),
    db.query<Planned>(`SELECT j.asset_id, j.scheduled_start, t.departed_at AS completed_at, j.status FROM fm.jobs j JOIN fm.job_time_on_site t ON t.job_id = j.id
                        WHERE j.site_id = $1 AND j.job_type = 'planned' AND j.scheduled_start > now() - interval '24 months'`, [siteId]),
    db.query<Visit>("SELECT asset_id, completed_at, is_repeat_visit FROM board.reactive_visits WHERE site_id = $1", [siteId]),
    db.query<Cert>("SELECT cert_type, system, issued_on::text, expires_on::text FROM fm.compliance_certificates WHERE site_id = $1", [siteId]),
    db.query(`SELECT a.asset_id, a.raised_at FROM fm.alerts a JOIN fm.assets x ON x.id = a.asset_id WHERE x.site_id = $1 AND a.alert_type IN ('sensor_threshold','sensor_trend')`, [siteId]),
    db.query<Reading>(`SELECT DISTINCT ON (r.asset_id, r.metric) r.asset_id, r.metric, r.value, r.recorded_at FROM fm.sensor_readings r JOIN fm.assets a ON a.id = r.asset_id
                        WHERE a.site_id = $1 AND r.recorded_at > now() - interval '2 days' ORDER BY r.asset_id, r.metric, r.recorded_at DESC`, [siteId]),
    db.query<OpenJob>(`SELECT DISTINCT ON (j.asset_id) j.asset_id, j.reference, u.display_name AS engineer, j.scheduled_start FROM fm.jobs j
                        LEFT JOIN fm.engineers e ON e.id = j.scheduled_engineer_id LEFT JOIN fm.users u ON u.id = e.user_id
                        WHERE j.site_id = $1 AND j.status NOT IN ('completed','cancelled') AND j.job_type = 'reactive' ORDER BY j.asset_id, j.reported_at DESC`, [siteId]),
    db.query("SELECT ct.hourly_rate, ct.callout_fee FROM fm.contracts ct JOIN fm.sites s ON s.customer_id = ct.customer_id WHERE s.id = $1 ORDER BY ct.ends_on DESC LIMIT 1", [siteId]),
    db.query(`SELECT coalesce(sum(invoiced_net) FILTER (WHERE job_type = 'planned'), 0) AS planned, coalesce(sum(invoiced_net) FILTER (WHERE job_type = 'reactive'), 0) AS reactive
                FROM board.jobs WHERE site_id = $1 AND completed_at > now() - interval '12 months'`, [siteId]),
    db.query("SELECT f.asset_id, f.cause_asset_id FROM fm.sensor_faults f JOIN fm.assets a ON a.id = f.asset_id WHERE a.site_id = $1 AND f.cleared_at IS NULL", [siteId]),
  ]);
  const readingsByAsset = new Map<string, Reading[]>();
  for (const r of readings.rows) readingsByAsset.set(r.asset_id, [...(readingsByAsset.get(r.asset_id) ?? []), r]);
  const now = new Date();
  const states = new Map<string, ReadingState[]>();
  for (const [id, list] of readingsByAsset) states.set(id, list.map((r) => evaluate(r.metric, Number(r.value), now).state));
  return {
    assets: assets.rows.map((a) => ({ ...a, system: a.system as System })), planned: planned.rows, visits: visits.rows,
    certs: certs.rows.map((c) => ({ ...c, system: c.system as System })), alerts: alerts.rows, readingsByAsset, states, openJobs: openJobs.rows,
    rates: { hourly: Number(rates.rows[0]?.hourly_rate ?? 65), callout: Number(rates.rows[0]?.callout_fee ?? 100) },
    spend: { planned: Number(spend.rows[0].planned), reactive: Number(spend.rows[0].reactive) },
    causeOf: new Map(faults.rows.map((f) => [f.asset_id as string, f.cause_asset_id as string])),
  };
}

const siteScore = (systems: SystemScore[]) => Math.round(systems.reduce((s, x) => s + SYSTEM_WEIGHT[x.system] * x.score, 0));
const ageOf = (a: Asset, at = new Date()) => (at.getTime() - new Date(a.install_date).getTime()) / (365.25 * DAY);

export async function healthReport(db: pg.Pool, siteId: string) {
  const d = await load(db, siteId);
  const now = new Date();
  const systems = SYSTEMS.map((s) => scoreAt(now, s, d, true));

  // 12-month trend: month ends going back, then today. Condition grades are as recorded today.
  const trend: { month: string; score: number }[] = [];
  for (let i = 11; i >= 1; i--) {
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i + 1, 0, 23, 59));
    trend.push({ month: end.toISOString().slice(0, 7), score: siteScore(SYSTEMS.map((s) => scoreAt(end, s, d, false))) });
  }
  trend.push({ month: now.toISOString().slice(0, 7), score: siteScore(systems) });

  // Risks: components and certificates, with the reasons that put them at the top.
  const repeatsOf = (id: string) => d.visits.filter((v) => v.asset_id === id && v.is_repeat_visit && v.completed_at.getTime() > now.getTime() - 365 * DAY).length;
  const faultsOf = (id: string) => d.visits.filter((v) => v.asset_id === id && v.completed_at.getTime() > now.getTime() - 365 * DAY).length;
  const candidates: { title: string; system: System; score: number; reasons: string[] }[] = [];
  for (const a of d.assets) {
    const age = ageOf(a);
    const st = d.states.get(a.id) ?? [];
    const reasons: string[] = [];
    let s = { A: 0, B: 10, C: 25, D: 40 }[a.condition_grade as "A"] ?? 20;
    if (a.condition_grade === "C" || a.condition_grade === "D") reasons.push(`condition grade ${a.condition_grade}`);
    s += Math.min(age / a.expected_life_years, 1.5) * 30;
    if (age >= a.expected_life_years * 0.8) reasons.push(`${Math.floor(age)} of ${a.expected_life_years} years' expected life`);
    const f = faultsOf(a.id), r = repeatsOf(a.id);
    s += f * 6 + r * 10;
    if (f) reasons.push(`${f} fault${f === 1 ? "" : "s"} in 12 months${r ? `, ${r} repeat` : ""}`);
    if (st.includes("alarm")) {
      s += 40;
      const bad = (d.readingsByAsset.get(a.id) ?? []).find((x) => evaluate(x.metric, Number(x.value), now).state === "alarm");
      if (bad) reasons.unshift(`${METRIC_UNITS[bad.metric]?.label ?? bad.metric} ${Number(bad.value).toFixed(bad.metric === "system_pressure_bar" ? 2 : 1)} ${METRIC_UNITS[bad.metric]?.unit ?? ""} now (out of range)`);
    } else if (st.includes("warning")) {
      s += 15;
      reasons.push("a reading to watch now");
    }
    if (reasons.length) candidates.push({ title: `${a.tag} ${a.name}`, system: a.system, score: s, reasons });
  }
  const latestCert = new Map<string, Cert>();
  for (const c of d.certs) if (!latestCert.has(c.cert_type) || latestCert.get(c.cert_type)!.expires_on < c.expires_on) latestCert.set(c.cert_type, c);
  for (const [type, c] of latestCert) {
    const left = (new Date(c.expires_on).getTime() - now.getTime()) / DAY;
    if (left < 30) candidates.push({ title: CERT_LABEL[type] ?? type, system: c.system, score: left < 0 ? 85 : 55, reasons: [left < 0 ? `expired ${Math.round(-left)} days ago` : `due in ${Math.ceil(left)} days`, "statutory compliance"] });
  }
  const required = CERTIFICATES.filter((c) => !c.needs || d.assets.some((x) => x.asset_type === c.needs));
  for (const c of required) if (!latestCert.has(c.type)) candidates.push({ title: CERT_LABEL[c.type] ?? c.type, system: c.system, score: 90, reasons: ["no certificate on file", "statutory compliance"] });
  const risks = candidates.sort((a, b) => b.score - a.score).slice(0, 3).map((c) => ({ ...c, level: c.score >= 70 ? "high" : "medium", systemLabel: SYSTEM_LABEL[c.system] }));

  // Prioritised actions with estimated costs.
  const labour = (h: number) => Math.round(h * d.rates.hourly);
  const actions: { priority: number; title: string; detail: string; cost: number; system: System; booked?: string }[] = [];
  for (const [type, c] of latestCert) {
    const left = (new Date(c.expires_on).getTime() - now.getTime()) / DAY;
    const def = CERTIFICATES.find((x) => x.type === type);
    if (left < 45) actions.push({ priority: left < 0 ? 1 : 2, title: CERT_LABEL[type] ?? type, detail: left < 0 ? `Expired ${new Date(c.expires_on).toLocaleDateString("en-GB")}: book now` : `Due ${new Date(c.expires_on).toLocaleDateString("en-GB")}: book the renewal`, cost: def?.cost ?? 250, system: c.system });
  }
  for (const c of required) {
    if (!latestCert.has(c.type)) actions.push({ priority: 1, title: CERT_LABEL[c.type] ?? c.type, detail: "No certificate on file: book now", cost: c.cost, system: c.system });
  }
  for (const a of d.assets) {
    const st = d.states.get(a.id) ?? [];
    const cause = d.causeOf.get(a.id);
    const job = d.openJobs.find((j) => j.asset_id === a.id) ?? (cause ? d.openJobs.find((j) => j.asset_id === cause) : undefined);
    const causeTag = cause && cause !== a.id ? d.assets.find((x) => x.id === cause)?.tag : undefined;
    if (st.includes("alarm")) {
      actions.push(job
        ? { priority: 1, title: `Fix ${a.tag} ${a.name}`, detail: causeTag ? `Out of range now, caused by ${causeTag}; job already booked` : "Out of range now; job already booked", cost: 0, system: a.system, booked: `${job.reference}${job.engineer ? ` · ${job.engineer}` : ""}` }
        : { priority: 1, title: `Investigate ${a.tag} ${a.name}`, detail: "Out of range now, no job booked", cost: Math.round(d.rates.callout + labour(2) + 80), system: a.system });
    }
    const due = d.planned.filter((p) => p.asset_id === a.id && !p.completed_at && p.status !== "cancelled" && p.scheduled_start.getTime() < now.getTime() - 14 * DAY);
    if (due.length) actions.push({ priority: 2, title: `Complete overdue planned maintenance on ${a.tag}`, detail: `${due.length} visit${due.length > 1 ? "s" : ""} more than 14 days late`, cost: labour(1.5) * due.length, system: a.system });
    const r = repeatsOf(a.id);
    if (r >= 1 && faultsOf(a.id) >= 2) actions.push({ priority: 2, title: `Root-cause review of ${a.tag} ${a.name}`, detail: `${faultsOf(a.id)} faults in 12 months, ${r} of them repeat visits`, cost: labour(3) + 150, system: a.system });
    const age = ageOf(a);
    if (a.condition_grade === "D" || age >= a.expected_life_years) {
      actions.push({ priority: 3, title: `Plan replacement of ${a.tag} ${a.name}`, detail: `Grade ${a.condition_grade}, ${Math.floor(age)} of ${a.expected_life_years} years' expected life`, cost: Number(a.replacement_cost), system: a.system });
    }
  }
  actions.sort((a, b) => a.priority - b.priority || b.cost - a.cost);

  // Five-year spend forecast (GBP, 3% a year inflation).
  const firstYear = now.getUTCMonth() >= 9 ? now.getUTCFullYear() + 1 : now.getUTCFullYear();
  const cdShare = d.assets.filter((a) => a.asset_class === "plant" && (a.condition_grade === "C" || a.condition_grade === "D")).length / Math.max(1, d.assets.filter((a) => a.asset_class === "plant").length);
  const forecast = [0, 1, 2, 3, 4].map((n) => {
    const year = firstYear + n;
    const infl = 1.03 ** (n + 1);
    const replacements = d.assets.reduce((s, a) => {
      const dueYear = new Date(a.install_date).getUTCFullYear() + a.expected_life_years;
      const planYear = a.condition_grade === "D" ? Math.min(dueYear, firstYear)
        : a.condition_grade === "C" ? Math.min(Math.max(dueYear, firstYear), firstYear + 2)
          : dueYear < firstYear ? firstYear + 1 : dueYear;
      return planYear === year ? s + Number(a.replacement_cost) : s;
    }, 0);
    const compliance = [...latestCert.entries()].reduce((s, [type, c]) => {
      const def = CERTIFICATES.find((x) => x.type === type);
      if (!def) return s;
      let renew = new Date(c.expires_on).getUTCFullYear();
      let count = 0;
      for (let k = 0; k < 20 && renew <= year; k++, renew = new Date(new Date(c.expires_on).getTime() + (k + 1) * def.months * 30.44 * DAY).getUTCFullYear()) if (renew === year) count++;
      return s + count * def.cost;
    }, 0);
    return {
      year,
      planned: Math.round(d.spend.planned * infl),
      reactive: Math.round(d.spend.reactive * (1 + 0.06 * cdShare) ** (n + 1) * infl),
      replacements: Math.round(replacements * infl),
      compliance: Math.round(compliance * infl),
    };
  }).map((y) => ({ ...y, total: y.planned + y.reactive + y.replacements + y.compliance }));

  return {
    score: siteScore(systems), systems, trend, risks, actions: actions.slice(0, 8), actionsTotal: actions.slice(0, 8).reduce((s, a) => s + a.cost, 0),
    forecast,
    method: { systemWeights: SYSTEM_WEIGHT, inputWeights: INPUT_WEIGHT, gradePoints: GRADE_POINTS, note: "Transparent heuristic. Condition grades are as recorded today for every month of the trend." },
  };
}
