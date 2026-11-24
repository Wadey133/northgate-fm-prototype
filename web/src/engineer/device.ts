// Location and camera helpers for the phone.

export type LocationMode = "device" | "simulated";

export interface Fix {
  lat: number;
  lng: number;
  accuracy: number;
  method: "gps" | "simulated";
  note?: string;
}

export function getLocationMode(): LocationMode {
  try {
    return localStorage.getItem("ngfm.locationMode") === "simulated" ? "simulated" : "device";
  } catch {
    return "device";
  }
}

export function setLocationMode(mode: LocationMode) {
  try {
    localStorage.setItem("ngfm.locationMode", mode);
  } catch {
    /* private mode: fine, the default is used */
  }
}

/** A simulated fix a few metres from a target point (for desktop demos and when GPS is unavailable). */
export function simulatedFix(target: { lat: number; lng: number }, note?: string): Fix {
  const j = () => (Math.random() - 0.5) * 0.00012; // about +/- 7 m
  return { lat: target.lat + j(), lng: target.lng + j(), accuracy: 8, method: "simulated", note };
}

/** Device GPS when allowed, else a simulated fix at `fallback` with the reason recorded. */
export function getFix(mode: LocationMode, fallback: { lat: number; lng: number }): Promise<Fix> {
  if (mode === "simulated") return Promise.resolve(simulatedFix(fallback, "Simulated location (demo mode)"));
  if (!("geolocation" in navigator) || !window.isSecureContext) {
    return Promise.resolve(simulatedFix(fallback, "This browser cannot share location here, so a simulated location was used"));
  }
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: Math.round(p.coords.accuracy), method: "gps" }),
      (err) => resolve(simulatedFix(fallback, `Location unavailable (${err.code === 1 ? "permission denied" : "no fix"}), so a simulated location was used`)),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
    );
  });
}

/** Reads a camera or library image and returns a downscaled JPEG data URL (max 1280 px, roughly 150 to 300 KB). */
export async function imageToDataUrl(file: File, max = 1280): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error("Could not read that image"));
      i.src = url;
    });
    const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas not available");
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.8);
  } finally {
    URL.revokeObjectURL(url);
  }
}
