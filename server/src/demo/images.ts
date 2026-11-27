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
