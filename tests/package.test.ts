// The install package (npm run package): what goes in, and what never does. Built here from the working tree, so it
// checks the files as they are now; the real package is built from the last commit the same way.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makePackage } from "../server/src/tools/make-package.js";

/** The entries of a zip file, from its central directory. */
function readZip(file: string): Map<string, Buffer> {
  const b = readFileSync(file);
  let end = b.length - 22;
  while (end >= 0 && b.readUInt32LE(end) !== 0x06054b50) end--;
  const count = b.readUInt16LE(end + 10);
  let p = b.readUInt32LE(end + 16);
  const out = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    const method = b.readUInt16LE(p + 10), size = b.readUInt32LE(p + 20);
    const nameLen = b.readUInt16LE(p + 28), extraLen = b.readUInt16LE(p + 30), commentLen = b.readUInt16LE(p + 32);
    const local = b.readUInt32LE(p + 42);
    const name = b.toString("utf8", p + 46, p + 46 + nameLen);
    const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    const raw = b.subarray(start, start + size);
    if (!name.endsWith("/")) out.set(name, method === 8 ? inflateRawSync(raw) : Buffer.from(raw));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

let dir = "";
let zip = new Map<string, Buffer>();
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "northgate-package-test-"));
  zip = readZip(makePackage({ outDir: dir, workingTree: true }));
}, 60_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("the install package", () => {
  it("has the scripts, settings and guide at the top, and the app with its Docker files beneath", () => {
    for (const f of ["Start Northgate demo.cmd", "Stop Northgate demo.cmd", "start.sh", "stop.sh", "settings.env", "READ ME FIRST.txt", "VERSION.txt",
      "app/Dockerfile", "app/docker-compose.demo.yml", "app/package-lock.json", "app/server/src/tools/first-run.ts", "app/db/migrations/001_core.sql"]) {
      expect(zip.has(`northgate-demo/${f}`), f).toBe(true);
    }
  });

  it("never holds secrets, certificates, built files or installed packages", () => {
    const bad = [...zip.keys()].filter((n) => /(^|\/)\.env($|\.(?!example$))|(^|\/)certs\/|\.key$|\.pem$|(^|\/)node_modules\/|(^|\/)dist\/|(^|\/)e2e-output\//.test(n));
    expect(bad).toEqual([]);
    expect(zip.get("northgate-demo/settings.env")!.toString()).toMatch(/^ANTHROPIC_API_KEY=$/m);
  });

  it("gives Windows scripts Windows line endings and the shell scripts Unix ones", () => {
    for (const f of ["Start Northgate demo.cmd", "Stop Northgate demo.cmd"]) {
      const text = zip.get(`northgate-demo/${f}`)!.toString();
      expect(text.split("\n").length - 1).toBe(text.split("\r\n").length - 1);
    }
    for (const f of ["start.sh", "stop.sh", "app/Dockerfile"]) expect(zip.get(`northgate-demo/${f}`)!.toString()).not.toContain("\r");
  });

  it("starts and stops from the package or from a download of the repository, with settings.env beside the script", () => {
    // In the package the app is in app/ beside the scripts; in a repository download it is the folder above demo-package/.
    for (const f of ["Start Northgate demo.cmd", "Stop Northgate demo.cmd"]) {
      const text = zip.get(`northgate-demo/${f}`)!.toString();
      expect(text).toContain('set "SETTINGS=%~dp0settings.env"');
      expect(text).toContain('if exist "%~dp0app\\docker-compose.demo.yml" (cd /d "%~dp0app") else (cd /d "%~dp0..")');
      expect(text).not.toContain("..\\settings.env");
    }
    for (const f of ["start.sh", "stop.sh"]) {
      const text = zip.get(`northgate-demo/${f}`)!.toString();
      expect(text).toContain('SETTINGS="$HERE/settings.env"');
      expect(text).not.toContain("../settings.env");
    }
    // A repository download has the same scripts in demo-package/, with the app around them.
    for (const f of ["Start Northgate demo.cmd", "start.sh", "settings.env"]) expect(zip.has(`northgate-demo/app/demo-package/${f}`), f).toBe(true);
  });

  it("answers only on this laptop, with demo mode on and its own project name", () => {
    const compose = zip.get("northgate-demo/app/docker-compose.demo.yml")!.toString();
    expect(compose).toMatch(/^name: northgate-demo$/m);
    expect(compose).toContain('"127.0.0.1:${DEMO_PORT:-8080}:3001"');
    expect(compose).toContain('DEMO_MODE: "true"');
    expect(compose).not.toMatch(/container_name|5432:5432/);
  });
});
