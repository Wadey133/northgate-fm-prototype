import { readOnlyPool } from "./db.js";
import { buildApp } from "./app.js";

const db = readOnlyPool();
const app = buildApp(db);
const port = Number(process.env.API_PORT ?? process.env.PORT ?? 3001);

app.listen({ port, host: "0.0.0.0" }).catch((err: unknown) => {
  app.log.error(err);
  process.exit(1);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void app.close().then(() => db.end()).then(() => process.exit(0));
  });
}
