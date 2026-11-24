// Prints the addresses to open for the two-device demo: the laptop URL and the phone URL on this network.
import { networkInterfaces } from "node:os";

const https = process.env.DEV_HTTPS !== "false";
const scheme = https ? "https" : "http";
const port = 5173;

const skip = /loopback|vethernet|wsl|docker|virtualbox|vmware|hyper-v|bluetooth/i;
const addresses = Object.entries(networkInterfaces())
  .filter(([name]) => !skip.test(name))
  .flatMap(([name, list]) => (list ?? []).filter((a) => a.family === "IPv4" && !a.internal).map((a) => ({ name, ip: a.address })));

const line = "─".repeat(62);
console.log(`\n${line}`);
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
if (https) console.log(" First visit on each device: accept the certificate warning (self-signed, local only).");
console.log(" Phone must be on the same network. Guest Wi-Fi often blocks this: use the laptop's mobile hotspot.");
console.log(` If the phone can't connect, allow port ${port} in Windows Firewall (see README, "Running the demo").`);
console.log(`${line}\n`);
