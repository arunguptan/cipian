#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");
const FILES = [
  "index.html",
  "styles.css",
  "app.js",
  "learning-sync-core.js",
  "learning-sync-client.js",
  "sw.js",
  "manifest.webmanifest",
  "version.json",
  "release.json",
  "SHA256SUMS.txt",
  "assets/icon.svg",
  "assets/icon-180.png",
  "assets/icon-192.png",
  "assets/icon-512.png",
];

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

async function copyFile(relative, manifest) {
  const source = path.join(ROOT, relative);
  const destination = path.join(DIST, relative);
  await fs.mkdir(path.dirname(destination), { recursive: true });
  const bytes = await fs.readFile(source);
  await fs.writeFile(destination, bytes);
  manifest.push({
    path: relative.replaceAll("\\", "/"),
    bytes: bytes.length,
    sha256: sha256(bytes),
  });
}

async function copyTree(relative, manifest) {
  const source = path.join(ROOT, relative);
  const entries = await fs.readdir(source, { withFileTypes: true });
  for (const entry of entries) {
    const child = path.join(relative, entry.name);
    if (entry.isDirectory()) {
      await copyTree(child, manifest);
    } else if (entry.isFile()) {
      await copyFile(child, manifest);
    }
  }
}

async function main() {
  const sourceRoot = path.resolve(ROOT);
  const distRoot = path.resolve(DIST);
  if (!distRoot.startsWith(sourceRoot + path.sep)) {
    throw new Error(`deployment directory escapes root: ${distRoot}`);
  }
  await fs.rm(distRoot, { recursive: true, force: true });
  await fs.mkdir(distRoot, { recursive: true });
  const manifest = [];
  for (const relative of FILES) await copyFile(relative, manifest);
  await copyTree("content", manifest);
  await copyTree("personal", manifest);
  await copyTree("vocab", manifest);
  await fs.writeFile(path.join(DIST, ".nojekyll"), "", "utf8");

  const deploymentManifest = {
    schema: 1,
    product: "词篇",
    generatedAt: new Date().toISOString(),
    files: manifest.sort((left, right) => left.path.localeCompare(right.path)),
  };
  const manifestBytes = Buffer.from(
    `${JSON.stringify(deploymentManifest, null, 2)}\n`,
    "utf8"
  );
  await fs.writeFile(path.join(DIST, "deploy-manifest.json"), manifestBytes);
  console.log(JSON.stringify({
    status: "BUILT",
    output: DIST,
    files: deploymentManifest.files.length + 1,
    bytes:
      deploymentManifest.files.reduce((total, file) => total + file.bytes, 0)
      + manifestBytes.length,
  }, null, 2));
}

main().catch((error) => {
  console.error(error?.stack || error?.message || String(error));
  process.exit(1);
});
