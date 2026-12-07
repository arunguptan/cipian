#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");
const includePrivateExamPack = process.argv.includes("--include-private-exam-pack");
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
const READING_FILES = [
  "reading/index.html",
  "reading/reader.html",
  "reading/pack.js",
  "reading/index.js",
  "reading/reader.js",
  "reading/styles.css",
  "reading/packs/config.json",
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

async function exists(file) {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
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
  for (const relative of [...FILES, ...READING_FILES]) {
    await copyFile(relative, manifest);
  }
  await copyTree("content", manifest);
  await copyTree("personal", manifest);
  await copyTree("vocab", manifest);
  await copyTree("reading/packs/synthetic", manifest);
  if (includePrivateExamPack) {
    await copyTree("reading/packs/private", manifest);
    const configPath = "reading/packs/config.json";
    const configBytes = Buffer.from(
      `${JSON.stringify({ private: true }, null, 2)}\n`,
      "utf8"
    );
    await fs.writeFile(path.join(DIST, configPath), configBytes);
    const configIndex = manifest.findIndex((item) => item.path === configPath);
    const configEntry = {
      path: configPath,
      bytes: configBytes.length,
      sha256: sha256(configBytes),
    };
    if (configIndex >= 0) manifest[configIndex] = configEntry;
    else manifest.push(configEntry);
  } else if (await exists(path.join(DIST, "reading/packs/private"))) {
    throw new Error("public build contains private exam pack");
  }
  await fs.writeFile(path.join(DIST, ".nojekyll"), "", "utf8");

  const deploymentManifest = {
    schema: 1,
    product: "词篇",
    generatedAt: new Date().toISOString(),
    privateExamPackIncluded: includePrivateExamPack,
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
    privateExamPackIncluded: includePrivateExamPack,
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
