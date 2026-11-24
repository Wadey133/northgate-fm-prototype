// Generates the installable-app icons and iPhone splash screens from one SVG, using headless Chrome.
// Run with: npm run icons   (outputs to web/public/icons; commit the results).
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer-core";

const OUT = path.resolve("web/public/icons");

function mark(size: number, { maskable = false } = {}) {
  // The mark: a node path (N) ending in a glowing teal point. Maskable icons keep it inside the 80% safe zone.
  const s = maskable ? 0.72 : 1;
  const o = (512 - 512 * s) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 512 512">
  <defs>
    <radialGradient id="g" cx="50%" cy="35%" r="75%"><stop offset="0" stop-color="#16212d"/><stop offset="1" stop-color="#0b1016"/></radialGradient>
    <filter id="glow" x="-1" y="-1" width="3" height="3"><feGaussianBlur stdDeviation="14"/></filter>
  </defs>
  <rect width="512" height="512" rx="${maskable ? 0 : 112}" fill="url(#g)"/>
  <g transform="translate(${o} ${o}) scale(${s})">
    <circle cx="256" cy="256" r="168" fill="none" stroke="#1f2b3a" stroke-width="8"/>
    <path d="M170 346V170l172 176V170" fill="none" stroke="#e7edf4" stroke-width="36" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="342" cy="170" r="34" fill="#14e0c8" filter="url(#glow)" opacity="0.8"/>
    <circle cx="342" cy="170" r="26" fill="#14e0c8"/>
  </g>
</svg>`;
}

function splash(w: number, h: number) {
  const icon = Math.round(Math.min(w, h) * 0.26);
  return `<!doctype html><html><body style="margin:0;width:${w}px;height:${h}px;background:#0b1016;display:flex;flex-direction:column;align-items:center;justify-content:center;font-family:system-ui,-apple-system,Segoe UI,sans-serif">
  ${mark(icon)}
  <div style="margin-top:${Math.round(icon * 0.22)}px;color:#e7edf4;font-size:${Math.round(icon * 0.2)}px;font-weight:600;letter-spacing:-0.01em">Northgate FM</div>
  <div style="margin-top:${Math.round(icon * 0.06)}px;color:#94a3b8;font-size:${Math.round(icon * 0.09)}px">One system of record</div>
</body></html>`;
}

const CHROME = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"]
  .find((p): p is string => !!p && existsSync(p));

async function main() {
  if (!CHROME) throw new Error("Chrome not found. Set CHROME_PATH.");
  mkdirSync(OUT, { recursive: true });
  writeFileSync(path.join(OUT, "icon.svg"), mark(512));
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage();
    const icon = async (name: string, size: number, maskable = false) => {
      await page.setViewport({ width: size, height: size });
      await page.setContent(`<!doctype html><body style="margin:0;background:transparent">${mark(size, { maskable })}</body>`);
      await page.screenshot({ path: path.join(OUT, name), omitBackground: !maskable });
    };
    await icon("icon-192.png", 192);
    await icon("icon-512.png", 512);
    await icon("maskable-512.png", 512, true);
    await icon("apple-touch-icon.png", 180, true);
    await icon("favicon-32.png", 32);
    // iPhone splash screens (portrait, device pixels).
    for (const [w, h] of [[1290, 2796], [1179, 2556], [1170, 2532], [1125, 2436], [828, 1792], [750, 1334]] as const) {
      await page.setViewport({ width: w, height: h });
      await page.setContent(splash(w, h));
      await page.screenshot({ path: path.join(OUT, `splash-${w}x${h}.png`) });
    }
    console.log(`Icons and splash screens written to ${OUT}`);
  } finally {
    await browser.close();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
