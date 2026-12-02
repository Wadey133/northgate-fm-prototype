// npm run package: the install package for colleagues, dist/northgate-demo-<date>-<commit>.zip.
// Built only from the last commit (git archive), so .env, certs/, keys and anything not committed can never get in:
//   northgate-demo/                  Start and Stop scripts, settings.env and the guide (from demo-package/)
//   northgate-demo/app/              the code, with Dockerfile and docker-compose.demo.yml
//   northgate-demo/VERSION.txt       the commit it was built from
// npm run package -- --working-tree builds from the files as they are now (committed or not, ignored files still left
// out), only to check a package before committing it. Never hand that one out.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

export function makePackage(opts: { outDir?: string; workingTree?: boolean } = {}): string {
  const outDir = opts.outDir ?? path.join(ROOT, "dist");
  const work = mkdtempSync(path.join(tmpdir(), "northgate-package-"));
  const git = (...a: string[]) => execFileSync("git", a, { cwd: ROOT, encoding: "utf8", env: { ...process.env, GIT_INDEX_FILE: path.join(work, "index") } }).trim();
  let commit = git("rev-parse", "--short", "HEAD");
  let date = git("show", "-s", "--format=%cs", "HEAD");
  let tree = "HEAD";
  try {
    if (opts.workingTree) {
      // A throwaway index: the real one (and so the next commit) is untouched.
      git("read-tree", "HEAD");
      git("add", "-A");
      tree = git("write-tree");
      commit = `${commit}-working`;
      date = new Date().toISOString().slice(0, 10);
    }
    // The package's own files, as committed (the .cmd files with Windows line endings, see .gitattributes).
    git("archive", "-o", path.join(work, "top.tar"), tree, "demo-package");
    execFileSync("tar", ["-xf", "top.tar"], { cwd: work });
    const top = path.join(work, "demo-package");
    writeFileSync(path.join(top, "VERSION.txt"),
      `Northgate FM demo, built from commit ${commit} of ${date}.\r\n` +
      (opts.workingTree ? "A trial package with uncommitted changes: not to be handed out.\r\n"
        : "Uncommitted changes on the machine that built it are not included.\r\n"));
    mkdirSync(outDir, { recursive: true });
    const out = path.join(outDir, `northgate-demo-${date}-${commit}.zip`);
    rmSync(out, { force: true });
    git("archive", "--format=zip", "-o", out, "--prefix=northgate-demo/",
      ...readdirSync(top).sort().map((f) => `--add-file=${path.join(top, f)}`),
      "--prefix=northgate-demo/app/", tree);
    return out;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const workingTree = process.argv.includes("--working-tree");
  const dirty = !workingTree && execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], { cwd: ROOT, encoding: "utf8" }).trim();
  if (dirty) console.warn("Note: there are uncommitted changes. The package is built from the last commit, without them.");
  console.log(`Package: ${makePackage({ workingTree })}`);
}
