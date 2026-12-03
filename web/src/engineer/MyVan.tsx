// The engineer's van on the phone: report a defect found on the walk-round check (with a photo), see what is due
// and open, and "What we record about me": the tracking hours, the private-use policy and every van record tied to
// this engineer. Primary action: report the defect.
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { ApiError, getJson, postEvent } from "../api";
import { Card, ErrorNote, PageSkeleton, PrimaryAction } from "../ui/kit";
import { getFix, getLocationMode, imageToDataUrl } from "./device";
import { pairWithVan, repairLine, timeOf } from "./VanCard";
import { MyDriving } from "./MyDriving";
import { VanView } from "../fleet/van3d/VanView";
import { dayLabel, miles, plateClass, policyText, VAN_EVENT_LABEL, whenDue, type MyRecordData, type MyVanData } from "../fleet/types";

export function MyVan() {
  const [v, setV] = useState<MyVanData | null>(null);
  const [rec, setRec] = useState<MyRecordData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState<string>("");
  const [text, setText] = useState("");
  const [photo, setPhoto] = useState<string | null>(null);
  const [busy, setBusy] = useState<"pair" | "defect" | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [a, b] = await Promise.all([getJson<MyVanData>("/api/fleet/my-van"), getJson<MyRecordData>("/api/fleet/my-van/record")]);
      setV(a);
      setRec(b);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);
  useEffect(() => { void load(); window.scrollTo({ top: 0 }); }, [load]);

  if (error && !v) return <div className="mx-auto max-w-2xl p-4"><ErrorNote message={error} /></div>;
  if (!v || !rec) return <PageSkeleton variant="list" label="Loading your van" />;

  const pair = async () => {
    setBusy("pair");
    setError(null);
    try {
      await pairWithVan(v);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not pair. Try again.");
    } finally {
      setBusy(null);
    }
  };
  const report = async () => {
    setBusy("defect");
    setError(null);
    try {
      const fix = v.privacy.insideNow ? await getFix(getLocationMode(), v.home) : null;
      await postEvent("/api/fleet/my-van/defects", { category, description: text, photo, location: fix ? { lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy, method: fix.method } : null });
      setDone(`Reported: ${v.categories.find((c) => c.key === category)?.label ?? category}. The fleet team can see it now and is booking the repair.`);
      setCategory("");
      setText("");
      setPhoto(null);
      await load();
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not report the defect. Try again.");
    } finally {
      setBusy(null);
    }
  };
  const chosen = v.categories.find((c) => c.key === category);
  const ready = category !== "" && text.trim().length >= 3;

  return (
    <div className="mx-auto max-w-2xl px-4 pt-3 pb-40 sm:pb-10" data-testid="my-van">
      <Link to="/engineer" className="-ml-2 inline-flex min-h-11 items-center rounded-full px-2 text-sm text-mist-300">← Today</Link>
      <header className="mt-2 mb-5 flex items-center gap-3">
        <h1 className={plateClass("lg")}>{v.van.registration}</h1>
        <div className="min-w-0">
          <p className="truncate font-medium">{v.van.model}</p>
          <p className="text-xs text-mist-400">{miles(v.van.odometer)} · {v.van.depot}{v.van.rangeMiles ? ` · ${v.van.rangeMiles} mi range` : ""}</p>
        </div>
      </header>

      {v.status.value === "off_road" && <p className="mb-4 rounded-xl bg-rose-400/10 px-4 py-3 text-sm text-rose-400">Don't drive this van: {v.status.reason}.</p>}
      {v.workOrders.length > 0 && (
        <ul className="mb-4 space-y-2" data-testid="my-van-repairs">
          {v.workOrders.map((w) => <li key={w.id} className={`rounded-xl px-4 py-3 text-sm ${w.status === "booked" ? "bg-teal-400/10 text-teal-400" : "bg-ink-850 text-mist-300"}`}>{repairLine(w)}</li>)}
        </ul>
      )}
      {done && <p role="status" className="mb-4 rounded-xl bg-teal-400/10 px-4 py-3 text-sm text-teal-400" data-testid="defect-done">{done}</p>}
      {error && <div className="mb-4"><ErrorNote message={error} /></div>}

      <div className="space-y-4">
        <VanView url="/api/fleet/my-van/parts" compact />
        <Card title="Today">
          {v.paired ? (
            <p className="text-sm">Paired at {timeOf(v.paired.at)} · {miles(v.paired.odometer)} · {v.paired.hasLocation ? "location recorded" : "no location recorded"}</p>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <p className="min-w-0 flex-1 text-sm text-mist-300">Not paired yet. Pairing your phone with the van's dashboard tablet tells the fleet team who is driving, and the tablet reads the mileage.</p>
              <button onClick={() => void pair()} disabled={busy !== null} className="min-h-11 rounded-full border border-teal-400/50 px-4 text-sm font-medium text-teal-400 disabled:opacity-50">
                {busy === "pair" ? "Pairing…" : "Pair with van"}
              </button>
            </div>
          )}
        </Card>

        <Link to="/engineer/van/photos" data-testid="photo-check-link" className="flex min-h-14 items-center justify-between gap-3 rounded-card border border-ink-700/60 bg-ink-900 px-5 py-3">
          <span><span className="block text-sm font-medium">Photo check</span><span className="block text-xs text-mist-400">Photograph the van; the AI points out any new damage</span></span>
          <span aria-hidden="true" className="text-teal-400">→</span>
        </Link>

        <Card title="Report a defect from your walk-round check">
          <fieldset>
            <legend className="sr-only">What is it about?</legend>
            <div className="grid grid-cols-2 gap-2">
              {v.categories.map((c) => (
                <label key={c.key} className={`flex min-h-12 cursor-pointer items-center rounded-xl border px-3 text-sm transition ${category === c.key ? "border-teal-400 bg-teal-400/10 text-teal-400" : "border-ink-700 bg-ink-850"}`}>
                  <input type="radio" name="category" value={c.key} checked={category === c.key} onChange={() => setCategory(c.key)} className="sr-only" data-category={c.key} />
                  {c.label}
                </label>
              ))}
            </div>
          </fieldset>
          {chosen?.severity === "safety" && <p className="mt-3 text-xs text-amber-400">This can affect safety: the fleet team is alerted straight away. If the van is not safe to drive, call the fleet team before setting off.</p>}
          <label className="mt-4 block text-sm text-mist-300" htmlFor="defect-text">What's wrong?</label>
          <textarea id="defect-text" value={text} onChange={(e) => setText(e.target.value)} rows={3} maxLength={500}
            placeholder="For example: nearside rear indicator not working" className="mt-1.5 w-full rounded-xl border border-ink-700 bg-ink-850 px-3 py-2.5 text-[15px] placeholder:text-mist-400" data-testid="defect-text" />
          <label className="mt-3 flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-ink-600 px-3 text-sm text-mist-300">
            <input type="file" accept="image/*" capture="environment" className="sr-only"
              onChange={async (e) => { const f = e.target.files?.[0]; if (f) setPhoto(await imageToDataUrl(f)); }} />
            {photo ? "Photo added · tap to change" : "Add a photo (optional)"}
          </label>
          {photo && <img src={photo} alt="Your photo of the defect" className="mt-3 max-h-40 rounded-lg" />}
        </Card>

        {(v.openDefects.length > 0 || v.due.length > 0) && (
          <Card title="Open and due">
            <ul className="space-y-2 text-sm">
              {v.openDefects.map((d) => <li key={d.eventId} className="rounded-xl bg-amber-400/10 px-3 py-2.5">{d.categoryLabel}: {d.description} <span className="text-xs text-mist-400">· reported {dayLabel(d.at.slice(0, 10))}</span></li>)}
              {v.due.map((d) => (
                <li key={d.kind} className={`flex justify-between gap-3 rounded-xl px-3 py-2.5 ${d.daysLeft <= 30 ? "bg-amber-400/10" : "bg-ink-850"}`}>
                  <span>{d.label}</span><span className="text-mist-400">{dayLabel(d.dueOn)} · {whenDue(d.daysLeft)}</span>
                </li>
              ))}
            </ul>
          </Card>
        )}

        <MyDriving />

        <Card title="What we record about me">
          <ul className="space-y-1.5 text-sm text-mist-300">
            <li>Your van's location is kept only between <strong className="text-mist-100">{rec.trackingHours.start}</strong> and <strong className="text-mist-100">{rec.trackingHours.end}</strong>. Outside those hours only the mileage is kept, never where you went.</li>
            <li>Your policy: <strong className="text-mist-100">{policyText(rec.usePolicy, rec.privateMilesPerYear)}</strong>. Private miles are worked out from the mileage before and after working hours, not from where you went.</li>
            <li>A camera in the load area (it never faces you) records only if a load door opens outside working hours or the alarm goes off. Clips are kept for 30 days unless one is needed for a review.</li>
            <li>Your fuel card purchases are matched to the van: the fuel it takes, its tank size and the forecourt. Outside working hours they are compared only with your home, as the van's location isn't kept then.</li>
            <li>A driving coach in the van counts harsh braking, harsh acceleration, speeding and idling in working hours only, never where. Your scores are for support, not discipline.</li>
            <li>Every record below is sealed and can't be changed. A person reviews any alert before anything happens.</li>
          </ul>
          <ol className="mt-3 divide-y divide-ink-800 rounded-xl bg-ink-850" data-testid="my-record">
            {rec.events.slice(0, 15).map((e) => (
              <li key={e.id} className="flex flex-wrap items-baseline gap-x-3 px-3 py-2.5 text-sm">
                <span className="w-24 shrink-0 font-mono text-xs text-mist-400">{new Date(e.at).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/London" })} {timeOf(e.at)}</span>
                <span className="min-w-0 flex-1">{VAN_EVENT_LABEL[e.type] ?? e.type}</span>
                <span className={`text-xs ${e.hasLocation ? "text-mist-400" : "text-teal-400"}`}>{e.hasLocation ? "location kept" : "no location"}</span>
              </li>
            ))}
          </ol>
        </Card>
      </div>

      <PrimaryAction label={busy === "defect" ? "Reporting…" : "Report defect"} busy={busy === "defect"} disabled={!ready || busy !== null} onClick={() => void report()}
        hint={ready ? undefined : "Choose what it's about and describe it"} />
    </div>
  );
}
