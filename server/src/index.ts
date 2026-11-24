import { appPool, boardPool, readOnlyPool } from "./db.js";
import { ClaudeTranslator } from "./board/translator.js";
import { buildApp } from "./app.js";
import { LiveHub } from "./live.js";

const read = readOnlyPool();
const write = appPool();
const live = new LiveHub(process.env.DATABASE_URL ?? "");
const board = boardPool();
// Board questions need an Anthropic API key (ANTHROPIC_API_KEY in .env). Without one the rest of the app still runs.
const translator = process.env.ANTHROPIC_API_KEY ? new ClaudeTranslator() : null;
if (!translator) console.warn("ANTHROPIC_API_KEY is not set: board questions are disabled until it is added to .env");
const app = buildApp({ read, write, live, board: { pool: board, translator } });
const port = Number(process.env.API_PORT ?? process.env.PORT ?? 3001);

live.start().then(() => app.listen({ port, host: "0.0.0.0" })).catch((err: unknown) => {
  app.log.error(err);
  process.exit(1);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void app.close().then(() => Promise.all([read.end(), write.end(), board.end(), live.stop()])).then(() => process.exit(0));
  });
}
