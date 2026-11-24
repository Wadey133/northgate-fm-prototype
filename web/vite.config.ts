import { existsSync, readFileSync } from "node:fs";
import { defineConfig, transformWithOxc, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import basicSsl from "@vitejs/plugin-basic-ssl";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));

/** Serves (dev) and emits (build) the TypeScript service worker as /sw.js at the site root. */
function serviceWorker(): Plugin {
  const src = fileURLToPath(new URL("./sw.ts", import.meta.url));
  const compile = async (version: string, dev: boolean) =>
    (await transformWithOxc(readFileSync(src, "utf8").replace("__BUILD_VERSION__", version).replace("__DEV__", String(dev)), src, { lang: "ts" })).code;
  return {
    name: "ngfm-service-worker",
    configureServer(server) {
      server.middlewares.use("/sw.js", (_req, res) => {
        void compile("dev", true).then((code) => {
          res.setHeader("content-type", "text/javascript; charset=utf-8");
          res.setHeader("cache-control", "no-cache");
          res.end(code);
        });
      });
    },
    async generateBundle() {
      this.emitFile({ type: "asset", fileName: "sw.js", source: await compile(String(Date.now()), false) });
    },
  };
}
// Phones only allow GPS, the camera and installing the app on secure pages. With `npm run certs` the dev server uses a
// certificate from the local demo CA (trusted once installed on a device); otherwise a self-signed one.
// Set DEV_HTTPS=false to serve plain HTTP.
const https = process.env.DEV_HTTPS !== "false";
const certDir = fileURLToPath(new URL("../certs/", import.meta.url));
const trusted = https && existsSync(`${certDir}dev.crt`) && existsSync(`${certDir}dev.key`)
  ? { cert: readFileSync(`${certDir}dev.crt`), key: readFileSync(`${certDir}dev.key`) } : null;

/** Lets a phone download the local CA certificate (public; never the key) at /northgate-demo-ca.crt. */
function caDownload(): Plugin {
  return {
    name: "ngfm-ca-download",
    configureServer(server) {
      server.middlewares.use("/northgate-demo-ca.crt", (_req, res) => {
        const ca = `${certDir}ca.crt`;
        if (!existsSync(ca)) { res.statusCode = 404; res.end("Run npm run certs first"); return; }
        res.setHeader("content-type", "application/x-x509-ca-cert");
        res.setHeader("content-disposition", 'attachment; filename="northgate-demo-ca.crt"');
        res.end(readFileSync(ca));
      });
    },
  };
}

export default defineConfig({
  root,
  plugins: [react(), tailwindcss(), serviceWorker(), caDownload(), ...(https && !trusted ? [basicSsl({ name: "northgate-fm-dev" })] : [])],
  server: {
    port: 5173,
    host: true,
    ...(trusted ? { https: trusted } : {}),
    proxy: { "/api": `http://localhost:${process.env.API_PORT ?? 3001}` },
  },
  build: { outDir: fileURLToPath(new URL("../dist/web", import.meta.url)), emptyOutDir: true },
});
