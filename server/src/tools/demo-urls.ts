// Prints the addresses to open for the two-device demo: the laptop URL and the phone URL on this network.
// If the local demo CA is set up (npm run certs) and this laptop's address has changed (new Wi-Fi, a mobile hotspot),
// it re-issues the laptop certificate first. The CA is unchanged, so devices that already trust it carry on working.
import { existsSync } from "node:fs";
import path from "node:path";
import { CERT_DIR, coveredAddresses, lanAddresses, makeCerts } from "./dev-certs.js";
import { networkInterfaces } from "node:os";

const https = process.env.DEV_HTTPS !== "false";
const scheme = https ? "https" : "http";
const port = 5173;
const trusted = https && existsSync(path.join(CERT_DIR, "ca.key"));

if (trusted) {
  const covered = new Set(coveredAddresses());
  if (lanAddresses().some((ip) => !covered.has(ip))) {
    console.log(" This laptop's network address changed: re-issuing its certificate from the local demo CA…");
    makeCerts();
  }
}

const skip = /loopback|vethernet|wsl|docker|virtualbox|vmware|hyper-v|bluetooth/i;
const addresses = Object.entries(networkInterfaces())
  .filter(([name]) => !skip.test(name))
  .flatMap(([name, list]) => (list ?? []).filter((a) => a.family === "IPv4" && !a.internal).map((a) => ({ name, ip: a.address })));

const line = "─".repeat(62);
console.log(`
${line}`);
console.log(" Northgate FM demo");
console.log(line);
console.log(` Laptop (client manager):  ${scheme}://localhost:${port}/manager`);
if (addresses.length === 0) {
  console.log(" Phone: no network connection found. Join Wi-Fi or start a mobile hotspot.");
}
for (const a of addresses) {
  console.log(` Phone (engineer):         ${scheme}://${a.ip}:${port}/engineer   (${a.name})`);
}
console.log(line);
if (trusted) console.log(" Certificate: local demo CA. A device that has installed it shows no warning (README, \"Installing the app\").");
else if (https) console.log(" First visit on each device: accept the certificate warning, or run npm run certs once (README, \"Installing the app\").");
console.log(" Phone must be on the same network. Guest Wi-Fi often blocks this: use the laptop's mobile hotspot.");
console.log(` If the phone can't connect, allow port ${port} in Windows Firewall (see README, "Running the demo").`);
console.log(" Presenter controls (reset, fast forward, faults, fraud): the ⚙ icon in the header.");
console.log(`${line}
`);
