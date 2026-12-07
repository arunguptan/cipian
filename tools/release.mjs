#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const VERSION_FILE = path.join(ROOT, "version.json");
const RELEASE_FILE = path.join(ROOT, "release.json");
const CHECKSUM_FILE = path.join(ROOT, "SHA256SUMS.txt");
const ASSETS = [
  "index.html",
  "styles.css",
  "app.js",
  "learning-sync-core.js",
  "learning-sync-client.js",
  "sw.js",
  "manifest.webmanifest",
  "version.json",
  "reading/index.html",
  "reading/reader.html",
  "reading/pack.js",
  "reading/index.js",
  "reading/reader.js",
  "reading/styles.css",
  "personal/seed-gaokao-855.json",
  "personal/word-details.json",
  "assets/icon.svg",
  "assets/icon-180.png",
  "assets/icon-192.png",
  "assets/icon-512.png",
];
const TEXT_EXTENSIONS = new Set([
  ".css",
  ".html",
  ".js",
  ".json",
  ".webmanifest",
]);

function option(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : "";
}

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

async function readReleaseBytes(relative, absolute) {
  const bytes = await fs.readFile(absolute);
  if (!TEXT_EXTENSIONS.has(path.extname(relative).toLowerCase())) {
    return bytes;
  }
  const normalized = Buffer.from(
    bytes.toString("utf8").replaceAll("\r\n", "\n"),
    "utf8"
  );
  if (!bytes.equals(normalized)) {
    await fs.writeFile(absolute, normalized);
  }
  return normalized;
}

async function main() {
  const current = JSON.parse(await fs.readFile(VERSION_FILE, "utf8"));
  const version = option("--version") || current.version;
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error(`版本号无效：${version}`);
  }

  const nextVersion = {
    ...current,
    version,
    build: new Date().toISOString().slice(0, 10),
  };
  await fs.writeFile(VERSION_FILE, `${JSON.stringify(nextVersion, null, 2)}\n`, "utf8");

  const packageFile = path.join(ROOT, "package.json");
  const packageData = JSON.parse(await fs.readFile(packageFile, "utf8"));
  packageData.version = version;
  await fs.writeFile(
    packageFile,
    `${JSON.stringify(packageData, null, 2)}\n`,
    "utf8"
  );

  const appFile = path.join(ROOT, "app.js");
  const appSource = await fs.readFile(appFile, "utf8");
  await fs.writeFile(
    appFile,
    appSource.replace(/const APP_VERSION = "[^"]+";/, `const APP_VERSION = "${version}";`),
    "utf8"
  );

  const serviceWorkerFile = path.join(ROOT, "sw.js");
  const serviceWorkerSource = await fs.readFile(serviceWorkerFile, "utf8");
  await fs.writeFile(
    serviceWorkerFile,
    serviceWorkerSource.replace(
      /const CACHE_VERSION = "[^"]+";/,
      `const CACHE_VERSION = "cipian-shell-v${version}";`
    ),
    "utf8"
  );

  const files = [];
  const lines = [];
  for (const relative of ASSETS) {
    const absolute = path.join(ROOT, relative);
    const bytes = await readReleaseBytes(relative, absolute);
    const digest = sha256(bytes);
    files.push({ path: relative, bytes: bytes.length, sha256: digest });
    lines.push(`${digest}  ${relative}`);
  }

  const release = {
    product: "词篇",
    version,
    channel: "stable",
    generatedAt: new Date().toISOString(),
    files,
  };
  await fs.writeFile(RELEASE_FILE, `${JSON.stringify(release, null, 2)}\n`, "utf8");
  await fs.writeFile(CHECKSUM_FILE, `${lines.join("\n")}\n`, "utf8");

  console.log(JSON.stringify({
    status: "RELEASED",
    version,
    release: RELEASE_FILE,
    checksums: CHECKSUM_FILE,
    files: files.length,
  }, null, 2));
}

main().catch((error) => {
  console.error(`[词篇] ${error?.stack || error?.message || error}`);
  process.exit(1);
});
