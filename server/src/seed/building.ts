// Building record and sensors seed step: a year of sensor history shaped by the jobs (faults, recoveries, filter
// changes), sensor alerts, and the Building view's extra components, pipework, compliance certificates and the
// faults the live simulator plays out.

import { BUILDING_CONNECTIONS, BUILDING_TEMPLATE, CERTIFICATES, LIFECYCLE, ZONE_NAMES, type AssetType } from "./reference.js";
import { addMinutes, dayFromIso, dayOfYear, isoFromDay, londonInstant, money, must, Rng } from "./util.js";
import type { SeedContext } from "./model.js";

export function seedBuilding(ctx: SeedContext) {
  const { rng, t, today, start, now, setupAt, seed, U, sites, assetAt, refOf } = ctx;
  const jobs = ctx.jobs;
  const samJobs = ctx.story.samJobs;
  const lhhJob = must(ctx.story.lhhJob, "Larkspur House story job");

  // ------------------------------------------------------------ sensor readings
  const faultWindows = new Map<string, { from: Date; to: Date; type: AssetType }[]>();
  const filterChanges = new Map<string, Date[]>();
  for (const j of jobs) {
    if (!j.workEnd) continue;
    if (j.jobType === "reactive") faultWindows.set(j.asset.id, [...(faultWindows.get(j.asset.id) ?? []), { from: j.reportedAt, to: j.workEnd, type: j.asset.type }]);
    if (j.asset.type === "ahu" && j.jobType === "planned") filterChanges.set(j.asset.id, [...(filterChanges.get(j.asset.id) ?? []), j.workEnd]);
  }
  const rmcB1 = assetAt("rmc", "B-01").id, rmcB2 = assetAt("rmc", "B-02").id, cdwP2 = assetAt("cdw", "P-02").id, cbsAhu = assetAt("cbs", "AHU-01").id, lhhWh = assetAt("lhh", "WH-01").id;
  const lhhFrom = addMinutes(lhhJob.reportedAt, -30 * 60);
  const STEP_H = 4;
  const outdoor = (at: Date) => {
    const day = Math.floor(at.getTime() / 86_400_000);
    const hour = at.getUTCHours();
    return 10.5 - 6.5 * Math.cos((2 * Math.PI * (dayOfYear(day) - 20)) / 365) + 3 * Math.sin((2 * Math.PI * (hour - 9)) / 24);
  };
  for (const site of sites) {
    for (const asset of site.assets) {
      for (const metric of asset.sensors) {
        const ids: string[] = [], metrics: string[] = [], times: Date[] = [], values: string[] = [];
        const windows = faultWindows.get(asset.id) ?? [];
        const changes = (filterChanges.get(asset.id) ?? []).sort((a, b) => a.getTime() - b.getTime());
        const firstAt = londonInstant(start, 0).getTime();
        for (let ms = firstAt; ms <= now.getTime(); ms += STEP_H * 3_600_000) {
          const at = new Date(ms);
          const tout = outdoor(at) + rng.normal(0, 1.2);
          const hourLocal = (at.getUTCHours() + 24) % 24;
          const occupied = hourLocal >= 6 && hourLocal <= 20;
          const inFault = windows.some((w) => at >= w.from && at <= w.to);
          const daysToNow = (now.getTime() - ms) / 86_400_000;
          let v = 0;
          switch (metric) {
            case "flow_temp_c": {
              const demand = Math.min(1, Math.max(0, (15.5 - tout) / 15));
              const lag = asset.tag === "B-02" ? 0.6 : 1;
              v = demand > 0.05 && occupied ? 50 + 28 * demand * lag + rng.normal(0, 1.5) : 24 + 6 * demand + rng.normal(0, 1);
              if (inFault) v = 21 + rng.normal(0, 1.5);
              if (asset.id === rmcB1 && daysToNow < 0.75) v = 19 + rng.normal(0, 1);
              break;
            }
            case "system_pressure_bar": {
              v = 1.5 + rng.normal(0, 0.03);
              if (inFault) v = 0.75 + rng.normal(0, 0.05);
              if ((asset.id === rmcB1 || asset.id === rmcB2) && daysToNow < 12) v = 0.55 + 0.9 * (daysToNow / 12) + rng.normal(0, 0.02);
              break;
            }
            case "chw_flow_temp_c": {
              const cooling = tout > 13 && occupied;
              v = cooling ? 6.5 + rng.normal(0, 0.4) : 11 + Math.max(0, tout - 5) * 0.3 + rng.normal(0, 0.6);
              if (inFault) v = 14.5 + rng.normal(0, 1);
              break;
            }
            case "vibration_mm_s": {
              v = 1.8 + rng.normal(0, 0.15);
              for (const w of windows) {
                const before = (w.from.getTime() - ms) / 86_400_000;
                if (before >= 0 && before < 12) v += 3.2 * (1 - before / 12);
                if (at >= w.from && at <= w.to) v += 3.2;
              }
              if (asset.id === cdwP2 && daysToNow < 35) v = 2.0 + 4.9 * (1 - daysToNow / 35) + rng.normal(0, 0.15);
              break;
            }
            case "supply_air_temp_c": {
              v = 19 + rng.normal(0, 0.6) + (tout > 20 ? 1.5 : 0);
              if (inFault) v = 13 + rng.normal(0, 1.2);
              break;
            }
            case "filter_dp_pa": {
              const last = changes.filter((c) => c.getTime() <= ms).pop();
              const since = last ? (ms - last.getTime()) / 86_400_000 : (ms - firstAt) / 86_400_000 + 40;
              v = 85 + since * 1.7 + rng.normal(0, 4);
              break;
            }
            case "stored_temp_c": {
              v = 62 + rng.normal(0, 0.6) - (hourLocal >= 7 && hourLocal <= 9 ? 3 : 0);
              if (asset.id === lhhWh && at >= lhhFrom && at <= (lhhJob.workEnd as Date)) v = 52 + rng.normal(0, 1);
              else if (inFault) v = 54 + rng.normal(0, 1.5);
              break;
            }
          }
          ids.push(asset.id); metrics.push(metric); times.push(at); values.push(v.toFixed(3));
        }
        for (let i = 0; i < ids.length; i++) t.sensor_readings.push({ asset_id: ids[i], metric: metrics[i], recorded_at: times[i], value: values[i] });
      }
    }
  }

  // ------------------------------------------------------------ alerts (sensor-driven; fraud alerts are left for detection later)
  for (const j of jobs) {
    if (j.jobType !== "reactive" || !j.workEnd || j.special) continue;
    const metric = { boiler: "flow_temp_c", chiller: "chw_flow_temp_c", pump: "vibration_mm_s", ahu: "supply_air_temp_c", water_heater: "stored_temp_c" }[j.asset.type as string];
    if (!metric || !j.asset.sensors.includes(metric)) continue;
    t.alerts.push({ id: rng.uuid(), alert_type: "sensor_threshold", severity: j.priority === "P1" ? "high" : "medium", status: "resolved", title: `${j.site.def.name} ${j.asset.tag}: ${j.title.toLowerCase()}`, evidence: JSON.stringify({ metric, rule: "outside normal band for 2+ readings", job_reference: refOf(j) }), asset_id: j.asset.id, job_id: j.id, engineer_id: null, invoice_id: null, raised_at: addMinutes(j.reportedAt, -35), resolved_at: j.workEnd, resolved_by: must(j.engineer, "e").userId, updated_at: j.workEnd });
  }
  t.alerts.push({ id: rng.uuid(), alert_type: "sensor_threshold", severity: "high", status: "resolved", title: "Larkspur House WH-01: stored hot water below 60 C (legionella control)", evidence: JSON.stringify({ metric: "stored_temp_c", min_value: 50.9, threshold: 60, hours_below: 26, job_reference: refOf(lhhJob) }), asset_id: lhhWh, job_id: lhhJob.id, engineer_id: null, invoice_id: null, raised_at: lhhFrom, resolved_at: lhhJob.workEnd, resolved_by: must(lhhJob.engineer, "e").userId, updated_at: lhhJob.workEnd });
  const [j1, , j3, j4] = samJobs;
  t.alerts.push({ id: rng.uuid(), alert_type: "sensor_threshold", severity: "critical", status: "open", title: "Riverside Medical Centre B-01: low system pressure lockout", evidence: JSON.stringify({ metric: "system_pressure_bar", latest: 0.55, threshold: 0.8, trend: "falling for 12 days", boiler_flow_temp_c: 19 }), asset_id: rmcB1, job_id: must(j1, "j1").id, engineer_id: null, invoice_id: null, raised_at: londonInstant(today, 6 * 60 + 31), resolved_at: null, resolved_by: null, updated_at: londonInstant(today, 6 * 60 + 31) });
  t.alerts.push({ id: rng.uuid(), alert_type: "sensor_trend", severity: "medium", status: "acknowledged", title: "Calder DC Wakefield P-02: vibration rising (bearing wear)", evidence: JSON.stringify({ metric: "vibration_mm_s", latest: 6.9, baseline: 1.9, trend_days: 35, iso_10816_zone: "C" }), asset_id: cdwP2, job_id: must(j3, "j3").id, engineer_id: null, invoice_id: null, raised_at: londonInstant(today - 6, 9 * 60 + 12), resolved_at: null, resolved_by: null, updated_at: londonInstant(today - 1, 14 * 60 + 25) });
  t.alerts.push({ id: rng.uuid(), alert_type: "sensor_threshold", severity: "low", status: "acknowledged", title: "Calder Bank Surgery AHU-01: filter pressure drop high", evidence: JSON.stringify({ metric: "filter_dp_pa", threshold: 250, note: "Filter change booked" }), asset_id: cbsAhu, job_id: must(j4, "j4").id, engineer_id: null, invoice_id: null, raised_at: londonInstant(today - 12, 8 * 60), resolved_at: null, resolved_by: null, updated_at: londonInstant(today - 12, 10 * 60) });

  // ------------------------------------------------------------ Building view: components, pipework, certificates, faults
  // A separate random stream, so adding building data does not change any of the data generated above.
  const brng = new Rng(seed ^ 0x5eed);
  for (const site of sites) {
    const zones = ZONE_NAMES[site.def.siteType] ?? ["Ground floor", "First floor"];
    const tagId = new Map(site.assets.map((a) => [a.tag, a.id]));
    for (const slot of BUILDING_TEMPLATE) {
      const year = brng.int(slot.yearRange[0], slot.yearRange[1]);
      const life = LIFECYCLE[slot.type];
      const used = (2026 - year) / life.life;
      const grade = used < 0.4 ? brng.pick(["A", "B"]) : used < 0.75 ? brng.pick(["B", "B", "C"]) : brng.pick(["C", "C", "D"]);
      const id = brng.uuid();
      tagId.set(slot.tag, id);
      t.assets.push({
        id, site_id: site.id, tag: slot.tag, asset_type: slot.type, name: slot.name(zones), location: slot.location, make: slot.make, model: slot.model,
        serial_number: `${site.def.code}-${slot.tag}-${brng.int(10000, 99999)}`,
        install_date: isoFromDay(dayFromIso(`${year}-${String(brng.int(1, 12)).padStart(2, "0")}-${String(brng.int(1, 28)).padStart(2, "0")}`)),
        condition_grade: grade, qr_code: `NGFM:${site.def.code}:${slot.tag}`, has_sensors: slot.sensors.length > 0,
        created_at: setupAt, created_by: U("joanne"), updated_at: setupAt,
        system: life.system, asset_class: slot.assetClass, expected_life_years: life.life, replacement_cost: money(life.cost),
      });
    }
    for (const [from, to, medium] of BUILDING_CONNECTIONS[site.def.template]) {
      t.asset_connections.push({ id: brng.uuid(), site_id: site.id, from_asset_id: must(tagId.get(from), from), to_asset_id: must(tagId.get(to), to), medium, created_at: setupAt });
    }
    // Certificate history: back-to-back renewals over the last ~18 months; a few lapse or are close to expiry.
    for (const c of CERTIFICATES) {
      if (c.needs && !site.assets.some((a) => a.type === c.needs)) continue;
      const validity = Math.round(c.months * 30.44);
      const roll = brng.next();
      let latestExpiry = today + brng.int(31, validity - 1);
      if (roll < 0.1) latestExpiry = today - brng.int(5, 60);            // lapsed
      else if (roll < 0.2) latestExpiry = today + brng.int(3, 30);       // due soon
      if (site.def.key === "rmc") latestExpiry = c.type === "fire_alarm_service" ? today + 14 : today + 60 + Math.round(roll * (validity - 61));
      if (site.def.key === "rmc" && c.type === "gas_safety") latestExpiry = today + 210;
      let expiry = latestExpiry;
      let n = 0;
      while (expiry - validity > start - 200 || n === 0) {
        const issued = expiry - validity;
        const code = c.type.split("_").map((w) => w[0]!.toUpperCase()).join("");
        t.compliance_certificates.push({
          id: brng.uuid(), site_id: site.id, asset_id: null, cert_type: c.type, system: c.system,
          reference: `${code}-${site.def.code}-${isoFromDay(issued).slice(0, 7).replace("-", "")}`, provider: c.provider,
          issued_on: isoFromDay(issued), expires_on: isoFromDay(expiry),
          outcome: brng.chance(0.15) ? "satisfactory_with_actions" : "satisfactory", created_at: londonInstant(issued, 12 * 60),
        });
        expiry = issued;
        n++;
      }
    }
  }
  // SIMULATION ONLY: faults the live sensor simulator plays out until the cause asset's job finishes work.
  const fault = (siteKey: string, tag: string, metric: string, value: number, causeTag: string, description: string, startedAt: Date) => {
    t.sensor_faults.push({ id: brng.uuid(), asset_id: assetAt(siteKey, tag).id, metric, fault_value: value.toFixed(3), cause_asset_id: assetAt(siteKey, causeTag).id, description, started_at: startedAt, cleared_at: null, cleared_by_job_id: null });
  };
  const lockout = londonInstant(today, 6 * 60 + 31);
  fault("rmc", "B-01", "system_pressure_bar", 0.55, "B-01", "Boiler 1 low-pressure lockout: system pressure falling for 12 days", lockout);
  fault("rmc", "B-01", "flow_temp_c", 19, "B-01", "Boiler 1 locked out: no heat output", lockout);
  fault("rmc", "B-02", "system_pressure_bar", 0.55, "B-01", "Shared system pressure low (same sealed system as Boiler 1)", lockout);
  fault("cdw", "P-02", "vibration_mm_s", 6.9, "P-02", "Chilled water pump bearing wear: vibration in ISO zone C", londonInstant(today - 35, 9 * 60));
  fault("cbs", "AHU-01", "filter_dp_pa", 292, "AHU-01", "Filters blocked: pressure drop above 250 Pa", londonInstant(today - 12, 8 * 60));
  fault("nlc", "WH-01", "stored_temp_c", 56.4, "WH-01", "Calorifier below 60 C: legionella control at risk", londonInstant(today, 5 * 60 + 30));
}
