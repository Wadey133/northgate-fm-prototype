import { appPool, boardPool, ownerPool, readOnlyPool } from "./db.js";
import { FraudDetector } from "./fraud/detector.js";
import { SensorSimulator } from "./building/simulator.js";
import { TelemetrySimulator } from "./fleet/telemetry.js";
import { removeExpiredFootage } from "./fleet/misuse.js";
import { demoModeEnabled } from "./demo/tamper.js";
import { ClaudeTranslator } from "./board/translator.js";
import { ClaudeDamageAnalyser } from "./fleet/damage.js";
import { buildApp } from "./app.js";
import { LiveHub } from "./live.js";

const read = readOnlyPool();
const write = appPool();
const live = new LiveHub(process.env.DATABASE_URL ?? "");
const board = boardPool();
// Board questions need an Anthropic API key (ANTHROPIC_API_KEY in .env). Without one the rest of the app still runs.
const translator = process.env.ANTHROPIC_API_KEY ? new ClaudeTranslator() : null;
if (!translator) console.warn("ANTHROPIC_API_KEY is not set: board questions and AI damage detection are off until it is added to .env");
// The same key lets Claude look at van photos for damage; without it, photo checks work by hand.
const damage = process.env.ANTHROPIC_API_KEY ? new ClaudeDamageAnalyser() : null;
// Demo mode only: the simulated-tamper control needs the owner role (see server/src/demo/tamper.ts).
const demoOwner = demoModeEnabled() ? ownerPool() : undefined;
if (demoOwner) console.warn("DEMO_MODE is on: the simulated database tamper control is available on the Auditor screen (Shift+D)");
// SIMULATION ONLY: stands in for a BMS feed (see server/src/building/simulator.ts).
const simulator = new SensorSimulator(write);
// SIMULATION ONLY: stands in for the vans' dashboard tablets (see server/src/fleet/telemetry.ts).
const telemetry = new TelemetrySimulator(write);
// Demo mode: the fraud checks look only at new activity, so the seeded anomalies wait for "Trigger fraud alert".
const detector = new FraudDetector(write, (m) => console.log(m), { onlyNewActivity: demoModeEnabled() });
const app = buildApp({ read, write, live, board: { pool: board, translator }, demoOwner, simulator, detector, damage });
// Load-area camera footage is kept for a set time (settings: fleet_camera_keep_days) unless an alert holds it.
const footage = setInterval(() => void removeExpiredFootage(write).catch(() => undefined), 6 * 3_600_000);
void removeExpiredFootage(write).catch(() => undefined);
const port = Number(process.env.API_PORT ?? process.env.PORT ?? 3001);

live.start().then(() => detector.start(live)).then(() => simulator.start(live)).then(() => telemetry.start()).then(() => app.listen({ port, host: "0.0.0.0" })).catch((err: unknown) => {
  app.log.error(err);
  process.exit(1);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    detector.stop();
    clearInterval(footage);
    simulator.stop();
    telemetry.stop();
    void app.close().then(() => Promise.all([read.end(), write.end(), board.end(), live.stop(), demoOwner?.end()])).then(() => process.exit(0));
  });
}
