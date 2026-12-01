// API client. Every write carries this browser's device id and an idempotency key that is reused on retry,
// so a flaky connection can never record the same step twice.

function randomId(): string {
  if (typeof crypto.randomUUID === "function" && window.isSecureContext) return crypto.randomUUID();
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

export function deviceId(): string {
  try {
    const existing = localStorage.getItem("ngfm.device");
    if (existing) return existing;
    const id = `web-${randomId().replace(/-/g, "").slice(0, 12)}`;
    localStorage.setItem("ngfm.device", id);
    return id;
  } catch {
    return "web-ephemeral";
  }
}

/** Demo stand-in for sign-in on the client manager screens: who is approving. */
export function actingUser(): string | null {
  try {
    return localStorage.getItem("ngfm.actingUser");
  } catch {
    return null;
  }
}
export function setActingUser(id: string) {
  try {
    localStorage.setItem("ngfm.actingUser", id);
  } catch {
    /* fine */
  }
}
function headers(json = false): Record<string, string> {
  const h: Record<string, string> = { "x-device-id": deviceId() };
  const acting = actingUser();
  if (acting) h["x-acting-user"] = acting;
  if (json) h["content-type"] = "application/json";
  return h;
}

export class ApiError extends Error {
  constructor(message: string, public readonly status: number, public readonly body: Record<string, unknown>) {
    super(message);
  }
}

export async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: headers() });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new ApiError(String(body.error ?? res.statusText), res.status, body);
  return body as T;
}

/** Save text as a file on this device. */
export function saveText(fileName: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** POST with up to 3 attempts on network failure, reusing the same idempotency key. */
export async function postEvent<T>(url: string, body: Record<string, unknown>): Promise<T> {
  const idempotencyKey = randomId();
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-device-id": deviceId() },
        body: JSON.stringify({ ...body, idempotencyKey, deviceTime: new Date().toISOString() }),
      });
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw new ApiError(String(json.error ?? res.statusText), res.status, json);
      return json as T;
    } catch (err) {
      if (err instanceof ApiError) throw err;
      lastErr = err;
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("Network error");
}

/** Plain JSON POST (manager actions). Not retried: approvals are guarded by row locks and status checks instead. */
export async function postJson<T>(url: string, body: Record<string, unknown> = {}, extra: Record<string, string> = {}): Promise<T> {
  const res = await fetch(url, { method: "POST", headers: { ...headers(true), ...extra }, body: JSON.stringify(body) });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new ApiError(String(json.error ?? res.statusText), res.status, json);
  return json as T;
}
