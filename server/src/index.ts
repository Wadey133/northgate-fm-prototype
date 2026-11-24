import { appPool, readOnlyPool } from "./db.js";
import { buildApp } from "./app.js";
import { LiveHub } from "./live.js";

const read = readOnlyPool();
const write = appPool();
const live = new LiveHub(process.env.DATABASE_URL ?? "");
const app = buildApp({ read, write, live });
const port = Number(process.env.API_PORT ?? process.env.PORT ?? 3001);

live.start().then(() => app.listen({ port, host: "0.0.0.0" })).catch((err: unknown) => {
  app.log.error(err);
  process.exit(1);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void app.close().then(() => Promise.all([read.end(), write.end(), live.stop()])).then(() => process.exit(0));
  });
}
