// Which tests and browser checks a change affects, so the whole run (about an hour) is needed only before a commit.
//   npm run test:affected               what has changed since the last commit
//   npm run test:affected -- --list     only say what would run
//   npm run test:affected -- --quick    while building: leave out files that mean everything (a migration), and say so
//   npm run test:affected -- --no-e2e   leave out the browser checks
//   npm run test:affected -- --base HEAD~1   compare with another commit
// The map is by area, not by imports: nearly every test loads the whole app. A file no rule knows, and anything every
// area relies on (migrations, the app itself, the ledger, the base seed), means everything. It never replaces the full run.
import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface Affected { tests: string[]; e2e: string[] }
export const ALL_E2E = ["engineer", "modules", "audit", "side-by-side", "building", "board", "van-view", "streams", "data-io", "responsive"];
const NONE: Affected = { tests: [], e2e: [] };
const t = (tests: string, e2e = ""): Affected => ({ tests: tests.split(" ").filter(Boolean), e2e: e2e.split(" ").filter(Boolean) });
const FLEET = "fleet fleet-servicing fleet-misuse fleet-inspections van-parts damage recovery-gate";
const SEEDED = "modules"; // the seed fingerprint

/** First match wins. "all" runs everything; a file that matches nothing also runs everything. */
export const RULES: [RegExp, Affected | "all"][] = [
  // the install package for colleagues (npm run package)
  [/^(Dockerfile|\.dockerignore|\.gitattributes|docker-compose\.demo\.yml)$|^demo-package\/|^server\/src\/tools\/make-package\.ts$/, t("package")],
  [/\.(md|pdf|html|cmd)$/, NONE],
  [/^(docs|e2e-output|\.claude|\.vscode)\//, NONE],
  [/^(\.gitignore|\.env\.example)$/, NONE],
  [/^tests\/affected(\.test)?\.ts$/, t("affected")],
  [/^package\.json$/, t("affected modules", "modules")], // scripts; a dependency change also touches package-lock.json
  // server
  [/^server\/src\/dataio\//, t("dataio dataio-master segment-rules dataio-finance dataio-reversal dataio-export fleet-misuse", "data-io responsive")],
  [/^server\/src\/registry\//, t("registry dataio-master billing", "data-io responsive")],
  [/^server\/src\/segments\//, t("segments segment-rules dataio-master ledger", "data-io responsive")],
  [/^server\/src\/access\//, t("access registry segments dataio dataio-master billing entities fraud-audit", "responsive")],
  [/^server\/src\/fleet\//, t(`${FLEET} engineer entities`, "van-view engineer responsive")],
  [/^server\/src\/engineer\//, t(`engineer billing demo-controls ${FLEET} board`, "engineer side-by-side building responsive")],
  [/^server\/src\/billing\//, t("billing entities fraud-audit ledger registry contract-fees", "side-by-side audit responsive")],
  [/^server\/src\/board\//, t("board entities sunburst", "board responsive")],
  [/^server\/src\/building\//, t("building demo-controls", "building responsive")],
  [/^server\/src\/fraud\//, t("fraud-audit demo-controls fleet-misuse fleet-inspections damage", "audit responsive")],
  [/^server\/src\/audit\//, t("fraud-audit entities ledger dataio-export contract-fees", "audit responsive")],
  [/^server\/src\/demo\//, t("demo-controls fraud-audit building fleet-misuse", "audit building responsive")],
  [/^server\/src\/modules\.ts$/, t("modules", "modules responsive")],
  [/^server\/src\/tools\//, NONE],
  [/^server\/src\/ledger\/balances\.ts$/, t("balances fraud-audit dataio-export sunburst", "audit board responsive")],
  [/^server\/src\/ledger\/sunburst\.ts$/, t("sunburst", "audit board responsive")],
  // the demo data: each module's own step; the shared steps affect everything
  [/^server\/src\/seed\/dataio-(load|master|finance|export)\.ts$/, t(`${SEEDED} dataio dataio-master dataio-finance dataio-reversal dataio-export`, "data-io responsive")],
  [/^server\/src\/seed\/dataio\.ts$/, t(`${SEEDED} dataio dataio-master ledger fleet-misuse entities`, "data-io responsive")],
  [/^server\/src\/seed\/fleet[a-z-]*\.ts$/, t(`${SEEDED} ${FLEET} ledger entities engineer`, "van-view engineer responsive")],
  [/^server\/src\/seed\/access\.ts$/, t(`${SEEDED} access registry segments dataio dataio-master billing`, "responsive")],
  [/^server\/src\/seed\/registry\.ts$/, t(`${SEEDED} registry dataio-master segments`, "data-io responsive")],
  [/^server\/src\/seed\/segments\.ts$/, t(`${SEEDED} segments segment-rules dataio-master ledger`, "data-io responsive")],
  [/^server\/src\/seed\/segment-rules\.ts$/, t(`${SEEDED} segment-rules segments`, "data-io responsive")],
  [/^server\/src\/seed\/damage-checks\.ts$/, t(`${SEEDED} damage fleet-inspections fleet-misuse`, "van-view engineer responsive")],
  [/^server\/src\/seed\/recovery-gate\.ts$/, t(`${SEEDED} recovery-gate damage access`, "van-view responsive")],
  [/^server\/src\/seed\/books(-reference)?\.ts$/, t(`${SEEDED} books ledger balances sunburst contract-fees entities fraud-audit board`, "board audit side-by-side responsive")],
  [/^server\/src\/seed\/building\.ts$/, t(`${SEEDED} building demo-controls board`, "building responsive")],
  // web: no unit tests; the browser checks that open those screens, and every screen at each width
  [/^web\/src\/dataio\//, t("", "data-io responsive")],
  [/^web\/src\/(segments|registry)\//, t("", "data-io responsive")],
  [/^web\/src\/ledger\//, t("", "audit board responsive")],
  [/^web\/src\/access\//, t("", "responsive")],
  [/^web\/src\/fleet\//, t("", "van-view engineer responsive")],
  [/^web\/src\/engineer\//, t("", "engineer side-by-side building streams responsive")],
  [/^web\/src\/manager\//, t("", "side-by-side audit responsive")],
  [/^web\/src\/(alerts|auditor)\//, t("", "audit board responsive")],
  [/^web\/src\/board\//, t("", "board responsive")],
  [/^web\/src\/building\//, t("", "building responsive")],
  [/^web\/src\/(records|pages)\//, t("", "audit board responsive")],
  [/^web\/src\/(settings\/|modules\.tsx|demoMode\.ts)/, t("", "modules audit responsive")],
  [/^web\//, { tests: [], e2e: ALL_E2E }], // the shell, the design system, live updates, the service worker
  // the tests themselves
  [/^tests\/e2e\/engineer-journey\.ts$/, t("", "engineer")],
  ...ALL_E2E.filter((x) => x !== "engineer").map((x): [RegExp, Affected] => [new RegExp(`^tests/e2e/${x}\\.ts$`), t("", x)]),
  [/^tests\/e2e\//, { tests: [], e2e: ALL_E2E }],
];

export function affected(files: string[], allTests: string[], quick = false): Affected & { all: string[] } {
  const tests = new Set<string>(), e2e = new Set<string>(), all: string[] = [];
  for (const f of files) {
    const own = /^tests\/([a-z-]+)\.test\.ts$/.exec(f);
    const rule = RULES.find(([re]) => re.test(f))?.[1] ?? (own ? t(own[1]!) : "all");
    if (rule === "all") all.push(f);
    else { rule.tests.forEach((x) => tests.add(x)); rule.e2e.forEach((x) => e2e.add(x)); }
  }
  if (all.length && !quick) return { tests: allTests, e2e: ALL_E2E, all };
  return { tests: allTests.filter((x) => tests.has(x)), e2e: ALL_E2E.filter((x) => e2e.has(x)), all };
}

export function changedFiles(root: string, base = "HEAD"): string[] {
  const git = (...a: string[]) => execFileSync("git", a, { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
  return [...new Set([...git("diff", "--name-only", "--no-renames", "-z", base), ...git("ls-files", "--others", "--exclude-standard", "-z")])];
}

export const testNames = (root: string): string[] =>
  [...new Set(execFileSync("git", ["ls-files", "-co", "--exclude-standard", "tests/*.test.ts"], { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean).map((f) => path.basename(f, ".test.ts")))].sort();

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const args = process.argv.slice(2);
  const at = args.indexOf("--base");
  const files = changedFiles(root, at >= 0 ? args[at + 1] : "HEAD");
  const quick = args.includes("--quick");
  const a = affected(files, testNames(root), quick);
  const e2e = args.includes("--no-e2e") ? [] : a.e2e;
  console.log(`${files.length} changed file${files.length === 1 ? "" : "s"}`);
  if (a.all.length) console.log(quick ? `Not covered by this quick run: ${a.all.join(", ")}` : `Everything, because of: ${a.all.join(", ")}`);
  console.log(`Tests: ${a.tests.join(", ") || "none"}\nBrowser checks: ${e2e.join(", ") || "none"}`);
  if (args.includes("--list")) return;
  const run = (what: string, cmd: string) => {
    const t0 = Date.now();
    const ok = spawnSync(cmd, { cwd: root, shell: true, stdio: "inherit" }).status === 0;
    return { what, ok, s: Math.round((Date.now() - t0) / 1000) };
  };
  const done = files.length ? [run("type checks", "npm run -s typecheck")] : [];
  if (a.tests.length) done.push(run("tests", `npx vitest run ${a.tests.map((x) => `tests/${x}.test.ts`).join(" ")}`));
  for (const x of e2e) done.push(run(`e2e:${x}`, `npm run -s e2e:${x}`));
  console.log(`\n${done.map((d) => `${d.ok ? "ok  " : "FAIL"} ${d.what} (${d.s} s)`).join("\n")}\nThis was the affected part only: the full run is still needed before a commit.`);
  if (done.some((d) => !d.ok)) process.exit(1);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
