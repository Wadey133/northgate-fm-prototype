// Prints a SHA-256 fingerprint of every table the demo seed would load, for a fixed day, without touching the database.
// Use it to prove a refactor of the seed changed nothing: run it before and after, and compare.
//   npm run seed:fingerprint            (day defaults to 2026-11-25)
//   npm run seed:fingerprint 2027-03-01
import { createHash } from "node:crypto";
import { generate, TABLE_ORDER } from "../seed/generate.js";
import { dayFromIso } from "../seed/util.js";

const day = process.argv[2] ?? "2026-11-25";
const data = generate(dayFromIso(day));
const sha = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");

const lines = TABLE_ORDER.map((t) => `${t.padEnd(26)} ${String(data.tables[t].length).padStart(7)}  ${sha(data.tables[t]).slice(0, 16)}`);
lines.push(`${"facts".padEnd(26)} ${"".padStart(7)}  ${sha(data.facts).slice(0, 16)}`);
console.log(`Seed fingerprint for ${day}`);
console.log(lines.join("\n"));
console.log(`ALL ${sha(lines.join("\n"))}`);
