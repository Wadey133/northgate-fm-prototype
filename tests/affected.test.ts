// The affected-tests map cannot quietly go stale: it names only tests and browser checks that exist, knows every product
// area, runs everything for what every area relies on and for files it does not know.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { affected, ALL_E2E, RULES, testNames } from "./affected.js";

const root = path.resolve(__dirname, "..");
const all = testNames(root);
const of = (...files: string[]) => affected(files, all);

describe("affected tests", () => {
  it("names only tests and browser checks that exist, and every browser check there is", () => {
    for (const [, r] of RULES) if (r !== "all") {
      for (const x of r.tests) expect(all, x).toContain(x);
      for (const x of r.e2e) expect(ALL_E2E, x).toContain(x);
    }
    const scripts = Object.keys((JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { scripts: object }).scripts).filter((s) => s.startsWith("e2e:")).map((s) => s.slice(4));
    expect([...ALL_E2E].sort()).toEqual(scripts.sort());
  });

  it("knows every product area, apart from the shared ones that mean everything", () => {
    const dirs = (d: string) => readdirSync(path.join(root, d), { withFileTypes: true }).filter((x) => x.isDirectory()).map((x) => x.name);
    const unknown = dirs("server/src").filter((d) => of(`server/src/${d}/some-new-file.ts`).all.length);
    expect(unknown).toEqual(["ledger", "seed"]);
    expect(dirs("web/src").filter((d) => of(`web/src/${d}/x.tsx`).e2e.length === 0)).toEqual([]);
  });

  it("every test is reached by some change other than to the test itself, or is part of the full run only", () => {
    const reached = new Set(RULES.flatMap(([, r]) => (r === "all" ? [] : r.tests)));
    expect(all.filter((x) => !reached.has(x))).toEqual(["database"]); // the schema itself: migrations mean everything
  });

  it("runs everything for a migration, the app, the ledger, the base seed or an unknown file", () => {
    for (const f of ["db/migrations/023_x.sql", "server/src/app.ts", "server/src/live.ts", "server/src/ledger/post.ts", "server/src/seed/core.ts", "server/src/seed/generate.ts", "tests/helpers.ts", "package-lock.json", "something/else.ts"]) {
      expect(of(f, "README.md"), f).toMatchObject({ tests: all, e2e: ALL_E2E, all: [f] });
    }
  });

  it("a quick run keeps to the areas, and names what it leaves out", () => {
    expect(affected(["db/migrations/023_x.sql", "server/src/dataio/service.ts"], all, true)).toEqual({ tests: ["dataio", "dataio-export", "dataio-finance", "dataio-master", "dataio-reversal", "fleet-misuse", "segment-rules"], e2e: ["data-io", "responsive"], all: ["db/migrations/023_x.sql"] });
  });

  it("runs a few things for one area, nothing for documents, and a test for itself", () => {
    expect(of("server/src/dataio/service.ts")).toMatchObject({ tests: ["dataio", "dataio-export", "dataio-finance", "dataio-master", "dataio-reversal", "fleet-misuse", "segment-rules"], e2e: ["data-io", "responsive"] });
    expect(of("web/src/board/Board.tsx")).toMatchObject({ tests: [], e2e: ["board", "responsive"] });
    expect(of("README.md", "docs/a.pdf", "start-demo.cmd")).toMatchObject({ tests: [], e2e: [], all: [] });
    expect(of("tests/ledger.test.ts")).toMatchObject({ tests: ["ledger"], e2e: [] });
    expect(of("tests/e2e/engineer-journey.ts")).toMatchObject({ tests: [], e2e: ["engineer"] });
    expect(existsSync(path.join(root, "tests/e2e/engineer-journey.ts"))).toBe(true);
  });
});
