import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import basicSsl from "@vitejs/plugin-basic-ssl";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
// Phones only allow GPS and the camera on secure pages, so the dev server uses a self-signed certificate.
// Set DEV_HTTPS=false to serve plain HTTP.
const https = process.env.DEV_HTTPS !== "false";

export default defineConfig({
  root,
  plugins: [react(), tailwindcss(), ...(https ? [basicSsl({ name: "northgate-fm-dev" })] : [])],
  server: {
    port: 5173,
    host: true,
    proxy: { "/api": `http://localhost:${process.env.API_PORT ?? 3001}` },
  },
  build: { outDir: fileURLToPath(new URL("../dist/web", import.meta.url)), emptyOutDir: true },
});
