// Creates a local certificate authority (once) and a certificate for this laptop's current addresses, so phones
// can install the app (installable apps need a *trusted* HTTPS page). Run with: npm run certs
// The CA is restricted by name constraints to localhost and private network addresses, so even if its key leaked it
// could not vouch for any public website. Files live in certs/ (git-ignored); only ca.crt is ever shared.
import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname, networkInterfaces } from "node:os";
import path from "node:path";

export const CERT_DIR = path.resolve("certs");

function openssl(): string {
  const candidates = ["openssl", "C:/Program Files/Git/usr/bin/openssl.exe", "C:/Program Files/Git/mingw64/bin/openssl.exe", "/usr/bin/openssl", "/opt/homebrew/bin/openssl"];
  for (const c of candidates) {
    try {
      execFileSync(c, ["version"], { stdio: "pipe" });
      return c;
    } catch {
      /* try the next */
    }
  }
  throw new Error("openssl not found. Install Git for Windows (includes openssl) or OpenSSL.");
}

export function lanAddresses(): string[] {
  const skip = /loopback|vethernet|wsl|docker|virtualbox|vmware|hyper-v|bluetooth/i;
  return Object.entries(networkInterfaces()).filter(([n]) => !skip.test(n))
    .flatMap(([, list]) => (list ?? []).filter((a) => a.family === "IPv4" && !a.internal).map((a) => a.address));
}

/** Addresses the current certificate covers (empty if there is none). */
export function coveredAddresses(): string[] {
  const crt = path.join(CERT_DIR, "dev.crt");
  if (!existsSync(crt)) return [];
  const san = new X509Certificate(readFileSync(crt)).subjectAltName ?? "";
  return san.split(", ").filter((x) => x.startsWith("IP Address:")).map((x) => x.slice("IP Address:".length));
}

export function makeCerts() {
  const bin = openssl();
  mkdirSync(CERT_DIR, { recursive: true });
  const f = (n: string) => path.join(CERT_DIR, n);
  const run = (args: string[]) => execFileSync(bin, args, { stdio: "pipe" });

  if (!existsSync(f("ca.key"))) {
    writeFileSync(f("ca.ext"), [
      "[req]", "distinguished_name = dn", "x509_extensions = v3_ca", "prompt = no",
      "[dn]", "CN = Northgate FM local demo CA", "O = Northgate FM prototype (local only)",
      "[v3_ca]", "basicConstraints = critical, CA:TRUE, pathlen:0", "keyUsage = critical, keyCertSign, cRLSign",
      "subjectKeyIdentifier = hash",
      "nameConstraints = critical, permitted;DNS:localhost, permitted;DNS:.local, permitted;IP:127.0.0.0/255.0.0.0, permitted;IP:10.0.0.0/255.0.0.0, permitted;IP:172.16.0.0/255.240.0.0, permitted;IP:192.168.0.0/255.255.0.0",
    ].join("\n"));
    run(["req", "-x509", "-new", "-newkey", "rsa:2048", "-nodes", "-sha256", "-days", "825", "-keyout", f("ca.key"), "-out", f("ca.crt"), "-config", f("ca.ext")]);
    console.log("Created a new local CA (certs/ca.crt). Install it on each device once: see the README, \"Installing the app\".");
  }

  const ips = ["127.0.0.1", ...lanAddresses()];
  const host = hostname().toLowerCase();
  writeFileSync(f("dev.ext"), [
    "basicConstraints = CA:FALSE", "keyUsage = critical, digitalSignature, keyEncipherment", "extendedKeyUsage = serverAuth",
    `subjectAltName = DNS:localhost, DNS:${host}.local, ${ips.map((ip) => `IP:${ip}`).join(", ")}`,
  ].join("\n"));
  run(["req", "-new", "-newkey", "rsa:2048", "-nodes", "-keyout", f("dev.key"), "-out", f("dev.csr"), "-subj", "/CN=Northgate FM demo (this laptop)"]);
  // 397 days: the longest a browser accepts for a server certificate.
  run(["x509", "-req", "-in", f("dev.csr"), "-CA", f("ca.crt"), "-CAkey", f("ca.key"), "-CAcreateserial", "-out", f("dev.crt"), "-days", "397", "-sha256", "-extfile", f("dev.ext")]);
  console.log(`Certificate for localhost and ${ips.slice(1).join(", ") || "no network address"} written to certs/dev.crt. Restart npm run demo to use it.`);
}

if (process.argv[1] && path.resolve(process.argv[1]).endsWith(path.join("tools", "dev-certs.ts"))) makeCerts();
