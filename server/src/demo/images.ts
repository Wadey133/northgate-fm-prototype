// DEMO ONLY: small generated images for "Fast forward" (a stand-in job photo and a customer signature).
// Plain PNG encoding with Node's zlib, so no image library is needed.
import { crc32, deflateSync } from "node:zlib";

function png(width: number, height: number, rgba: Uint8Array): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // no filter
    Buffer.from(rgba.buffer, y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** A calm slate-to-teal placeholder "photo" with a plant-room silhouette. */
export function demoPhoto(kind: "before" | "after"): string {
  const w = 320, h = 240;
  const px = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const t = (x + y) / (w + h);
      const boiler = x > 110 && x < 210 && y > 50 && y < 200;
      const pipe = (y > 70 && y < 80 && x > 210) || (x > 60 && x < 70 && y > 120);
      const glow = kind === "after" ? 1 : 0.55;
      px[i] = boiler ? 52 : pipe ? 200 * glow : 16 + 20 * t;
      px[i + 1] = boiler ? 64 : pipe ? 160 * glow : 22 + 90 * t * glow;
      px[i + 2] = boiler ? 85 : pipe ? 70 : 30 + 70 * t * glow;
      px[i + 3] = 255;
    }
  }
  return `data:image/png;base64,${png(w, h, px).toString("base64")}`;
}

/** A signature-like stroke in dark ink on a transparent background. */
export function demoSignature(): string {
  const w = 400, h = 120;
  const px = new Uint8Array(w * h * 4);
  const dot = (cx: number, cy: number, r: number) => {
    for (let y = Math.floor(cy - r); y <= cy + r; y++) for (let x = Math.floor(cx - r); x <= cx + r; x++) {
      if (x < 0 || y < 0 || x >= w || y >= h || (x - cx) ** 2 + (y - cy) ** 2 > r * r) continue;
      const i = (y * w + x) * 4;
      px[i] = 11; px[i + 1] = 16; px[i + 2] = 22; px[i + 3] = 255;
    }
  };
  for (let t = 0; t <= 1; t += 0.0008) {
    const x = 30 + t * 340;
    const y = 64 - Math.sin(t * 13) * 26 * (1 - t * 0.4) + Math.sin(t * 41) * 6;
    dot(x, y, 2.2);
  }
  return `data:image/png;base64,${png(w, h, px).toString("base64")}`;
}

/**
 * A still frame from the load-area camera (infrared-style, greyscale-green): racking down both sides, the rear doors
 * open on the night, and a figure at the doors. The van and time vary the grain, so each frame has its own SHA-256.
 * It faces the load area, never the driver.
 */
export function cameraStill(registration: string, at: Date): Buffer {
  const w = 320, h = 200;
  const px = new Uint8Array(w * h * 4);
  let s = [...`${registration}${at.toISOString()}`].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7);
  const noise = () => { s = (s * 1664525 + 1013904223) >>> 0; return (s >>> 24) / 255; };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const cx = Math.abs(x - w / 2);
      const floor = y > 150 - (cx / (w / 2)) * 40;
      const racking = (x < 70 || x > 250) && y % 34 < 3;
      const doorway = x > 120 && x < 200 && y > 40 && y < 170;
      const figure = (x - 168) ** 2 / 90 + (y - 78) ** 2 / 90 < 1 || (x > 154 && x < 182 && y > 88 && y < 170);
      let v = floor ? 70 : 38;
      if (racking) v = 120;
      if (doorway) v = 150 - (y - 40) * 0.4;
      if (doorway && figure) v = 22;
      v = v * (1 - (cx / w) * 0.6) + noise() * 26;
      px[i] = v * 0.55; px[i + 1] = v; px[i + 2] = v * 0.6; px[i + 3] = 255;
    }
  }
  return png(w, h, px);
}

const seedOf = (text: string) => [...text].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 11);
/** Coarse grain: one value per 8 x 8 block, so the images stay small and quick to compress. */
const grain = (seed: number, x: number, y: number) => ((Math.imul(seed ^ ((x >> 3) * 73856093) ^ ((y >> 3) * 19349663), 2654435761) >>> 0) >>> 24) / 255;

/**
 * A handover photo of one side of the van (or its load area or dashboard): a calm slate scene with the van's
 * outline, and a pale mark on any panel the new driver ticked as damaged. Each van, view and time differs slightly.
 * With scrape set (demo sample photos for the AI damage check), a fresh scrape runs along the lower door; without
 * it the image is exactly as before.
 */
export function vanViewPhoto(view: string, key: string, damaged: boolean, scrape = false): Buffer {
  const w = 240, h = 150;
  const px = new Uint8Array(w * h * 4);
  const s = seedOf(`${view}${key}`);
  const side = view === "nearside" || view === "offside";
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const sky = y < 70;
      let r = sky ? 120 : 70, g = sky ? 138 : 74, b = sky ? 150 : 78;
      const body = side ? x > 24 && x < 216 && y > 40 && y < 118 : x > 60 && x < 180 && y > 30 && y < 120;
      const glass = side ? x > 170 && x < 210 && y > 46 && y < 74 : x > 74 && x < 166 && y > 38 && y < 66;
      const wheel = side && y > 108 && y < 132 && ((x - 62) ** 2 + (y - 118) ** 2 < 180 || (x - 178) ** 2 + (y - 118) ** 2 < 180);
      if (view === "load_area") { const shelf = y % 28 < 3 && (x < 60 || x > 180); r = shelf ? 150 : 58; g = shelf ? 150 : 62; b = shelf ? 140 : 66; }
      else if (view === "dashboard") { const dial = (x - 120) ** 2 + (y - 80) ** 2 < 900; r = dial ? 30 : 36; g = dial ? 200 : 40; b = dial ? 180 : 46; }
      else if (wheel) { r = g = b = 24; }
      else if (glass) { r = 60; g = 84; b = 100; }
      else if (body) { r = 226; g = 230; b = 232; }
      const mark = damaged && body && !glass && (x - (side ? 90 : 120)) ** 2 / 400 + (y - 96) ** 2 / 30 < 1;
      if (mark) { r = 150; g = 120; b = 100; }
      if (scrape && body && !glass && x > 112 && x < 176) {
        const line = (k: number) => Math.abs(y - (k + (x - 112) * 0.14 + Math.sin(x / 3) * 0.8));
        if (line(84) < 1.3 || line(89) < 0.9 || (line(86) < 2.4 && grain(s ^ 0x77, x * 2, y * 2) > 0.55)) { r = 82; g = 74; b = 70; }
      }
      r = Math.min(r, 240); g = Math.min(g, 240); b = Math.min(b, 240);
      const n = grain(s, x, y) * 8;
      px[i] = r + n; px[i + 1] = g + n; px[i + 2] = b + n; px[i + 3] = 255;
    }
  }
  return png(w, h, px);
}

/** The drive-through scanner's composite image: the van from above in false colour, with damage marked in amber. */
export function scannerImage(key: string, damagedPanels: string[]): Buffer {
  const w = 320, h = 160;
  const px = new Uint8Array(w * h * 4);
  const s = seedOf(key);
  const zone = (x: number, y: number) => (x < 90 ? "front" : x > 250 ? "rear" : y < 60 ? "offside" : y > 100 ? "nearside" : "roof");
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const van = x > 40 && x < 290 && y > 30 && y < 130;
      let r = 14, g = 22, b = 30;
      if (van) {
        const hit = damagedPanels.includes(zone(x, y)) && grain(s, x, y) > 0.3;
        r = hit ? 236 : 20; g = hit ? 180 : 120 + (x % 40 < 2 ? 60 : 0); b = hit ? 36 : 112;
      }
      const n = grain(s ^ 0x5bd1, x, y) * 12;
      px[i] = r + n; px[i + 1] = g + n; px[i + 2] = b + n; px[i + 3] = 255;
    }
  }
  return png(w, h, px);
}
