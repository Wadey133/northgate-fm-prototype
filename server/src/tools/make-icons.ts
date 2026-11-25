// Generates the installable-app icons and iPhone splash screens from one SVG, using headless Chrome.
// Run with: npm run icons   (outputs to web/public/icons; commit the results).
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer-core";
import { BRAND, markSvg } from "../../../web/src/brand/mark.js";

const OUT = path.resolve("web/public/icons");

// The mark itself is drawn in web/src/brand/mark.ts (shared with the app and the PDF certificates).
const mark = (size: number, { maskable = false } = {}) => markSvg({ size, maskable });

function splash(w: number, h: number) {
  const icon = Math.round(Math.min(w, h) * 0.26);
  return `<!doctype html><html><body style="margin:0;width:${w}px;height:${h}px;background:${BRAND.nightSlate};display:flex;flex-direction:column;align-items:center;justify-content:center;font-family:Inter,system-ui,-apple-system,Segoe UI,sans-serif">
  ${mark(icon)}
  <div style="margin-top:${Math.round(icon * 0.24)}px;color:#ffffff;font-size:${Math.round(icon * 0.22)}px;font-weight:800;letter-spacing:0.01em;text-transform:uppercase">Northgate <span style="color:${BRAND.teal}">FM</span></div>
  <div style="margin-top:${Math.round(icon * 0.08)}px;color:#93a4b5;font-size:${Math.round(icon * 0.075)}px;font-weight:600;letter-spacing:0.22em;text-transform:uppercase">Facilities management</div>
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
