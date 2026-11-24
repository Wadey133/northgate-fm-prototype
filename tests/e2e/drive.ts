// Shared browser helpers for the end-to-end scripts: find Chrome, click when enabled, and drive one job on the phone.
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Page } from "puppeteer-core";

export function chromePath(): string {
  const candidates = [
    process.env.CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ].filter((p): p is string => !!p);
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error("Chrome not found. Set CHROME_PATH.");
  return found;
}

export const button = (label: string) => `button::-p-text(${label})`;

export async function clickWhenEnabled(page: Page, label: string) {
  await page.waitForFunction((l) => [...document.querySelectorAll("button")].some((b) => b.textContent?.includes(l) && !b.disabled), { timeout: 15_000, polling: 100 }, label);
  // Like a person would: bring the control to the middle of the screen, clear of the sticky action bar.
  await page.evaluate((l) => {
    const b = [...document.querySelectorAll("button")].find((x) => x.textContent?.includes(l) && !x.disabled);
    b?.scrollIntoView({ block: "center" });
  }, label);
  await page.locator(button(label)).click();
}

export async function tickAll(page: Page) {
  const boxes = await page.$$("label:has(input[type=checkbox]:not(:checked))");
  for (const b of boxes) {
    // Bring each one to the middle of the screen first, clear of the sticky header and action bar.
    await b.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await b.click();
  }
}

export interface JobPoints {
  accessPoint: { lat: number; lng: number };
  travel: { origin: { lat: number; lng: number } };
}

export interface DriveHooks {
  shot?: (name: string) => Promise<void>;
  /** Called once the engineer is on site and working. */
  onWorking?: () => Promise<void>;
  /** Called immediately before the Sign off tap. */
  beforeSignOff?: () => Promise<void>;
  /** Exercise the geofence challenge by first confirming arrival from the starting point. */
  challengeGeofence?: boolean;
  outDir: string;
}

/** Drives a job from its Prepare screen to "Job complete" on a phone-sized page using device GPS. */
export async function driveJob(page: Page, points: JobPoints, hooks: DriveHooks) {
  const shot = hooks.shot ?? (async () => undefined);
  await page.setGeolocation({ latitude: points.travel.origin.lat, longitude: points.travel.origin.lng, accuracy: 12 });
  await page.waitForSelector(button("Complete pre-journey check"));
  await shot("02-prepare");
  await tickAll(page);
  await clickWhenEnabled(page, "Complete pre-journey check");

  await page.waitForSelector(button("Start travel"));
  await shot("03-travel");
  await clickWhenEnabled(page, "Start travel");

  await page.waitForSelector(button("Confirm arrival"));
  if (hooks.challengeGeofence) {
    await clickWhenEnabled(page, "Confirm arrival");
    await page.waitForSelector("::-p-text(Record anyway (flagged))");
    await shot("04-arrive-outside-geofence");
  }
  await page.setGeolocation({ latitude: points.accessPoint.lat, longitude: points.accessPoint.lng, accuracy: 6 });
  await clickWhenEnabled(page, "Confirm arrival");

  await page.waitForSelector("::-p-text(checks to go)");
  await shot("05-checklist-locked");
  await tickAll(page);
  await clickWhenEnabled(page, "Confirm safety checks");

  await page.waitForSelector(button("Start work"));
  await shot("06-work-asset-library");
  await clickWhenEnabled(page, "Start work");
  await page.waitForSelector(button("Finish work"));
  await hooks.onWorking?.();

  await page.type("#r-system_pressure_bar", "1.5");
  await page.evaluate(() => {
    const row = document.querySelector("#r-system_pressure_bar")?.parentElement;
    (row?.querySelector("button") as HTMLButtonElement | null)?.click();
  });
  await page.waitForSelector("::-p-text(Recorded 1.5)");
  await page.select("select[aria-label=Part]", "NG-BLR-0101");
  await clickWhenEnabled(page, "Use part");
  await page.waitForSelector("::-p-text(left)");
  await page.type("textarea[aria-label=Note]", "Pressure sensor failed open. Replaced, re-pressurised to 1.5 bar, lockout cleared.");
  await clickWhenEnabled(page, "Add note");
  await page.waitForFunction(() => !(document.querySelector("textarea[aria-label=Note]") as HTMLTextAreaElement).value);

  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAKklEQVR42mNkYPhfz0AEYBxVSF+FjIyMDAzEKmZkZCRe8aiCUQWjCoaoAgD4rgkRtcqgQgAAAABJRU5ErkJggg==", "base64");
  const photoPath = path.join(hooks.outDir, "test-photo.png");
  writeFileSync(photoPath, png);
  for (const kind of ["before", "after"]) {
    const input = await page.$(`input[data-testid=photo-${kind}]`);
    if (!input) throw new Error(`no ${kind} input`);
    await (input as unknown as { uploadFile: (p: string) => Promise<void> }).uploadFile(photoPath);
    await page.waitForSelector(`img[alt="${kind} photo"]`);
  }
  await shot("07-work-recorded");
  await clickWhenEnabled(page, "Finish work");

  await page.waitForSelector("#customer-name");
  await tickAll(page);
  await page.type("#customer-name", "Julie Thwaite");
  const pad = await page.$("[data-testid=signature-pad]");
  await pad?.scrollIntoView();
  const box = await pad?.boundingBox();
  if (!box) throw new Error("no signature pad");
  await page.mouse.move(box.x + 30, box.y + 110);
  await page.mouse.down();
  for (let i = 0; i <= 30; i++) await page.mouse.move(box.x + 30 + i * 9, box.y + 110 - Math.sin(i / 3) * 35);
  await page.mouse.up();
  await shot("08-sign-off");
  await hooks.beforeSignOff?.();
  await clickWhenEnabled(page, "Sign off");

  await page.waitForSelector(button("Confirm departure"));
  await shot("09-leave");
  await clickWhenEnabled(page, "Confirm departure");
  await page.waitForSelector("::-p-text(Job complete)");
  await shot("10-complete");
}
