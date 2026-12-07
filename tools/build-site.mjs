#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { APP_FILES, READING_SHELL_FILES } from "./site-manifest.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");
const includePrivateExamPack = process.argv.includes("--include-private-exam-pack");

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

async function readJson(file) {
  return JSON.parse(await fs.readFile(file, "utf8"));
}

function safeRelativePath(value) {
  const normalized = String(value || "").replaceAll("\\", "/");
  if (
    !normalized ||
    normalized.startsWith("/") ||
    normalized.split("/").includes("..")
  ) {
    throw new Error(`unsafe deployment path: ${value}`);
  }
  return normalized;
}

async function copyContent(manifest) {
  const manifestPath = "content/manifest.json";
  await copyFile(manifestPath, manifest);
  const content = await readJson(path.join(ROOT, manifestPath));
  for (const pack of content.packs || []) {
    const id = safeRelativePath(pack.id);
    if (id.includes("/")) throw new Error(`invalid content pack id: ${pack.id}`);
    await copyFile(`content/${id}/manifest.json`, manifest);
    await copyFile(`content/${id}/reader.html`, manifest);
  }
}

async function copyPersonal(manifest) {
  for (const relative of [
    "personal/seed-gaokao-855.json",
    "personal/word-details.json",
  ]) {
    await copyFile(relative, manifest);
  }
}

async function copyVocab(manifest) {
  const vocabManifestPath = "vocab/manifest.json";
  await copyFile(vocabManifestPath, manifest);
  await copyFile("vocab/catalog.json", manifest);
  const vocab = await readJson(path.join(ROOT, vocabManifestPath));
  for (const page of vocab.pages || []) {
    for (const relative of [
      safeRelativePath(page.path),
      safeRelativePath(page.manifestPath),
    ]) {
      if (!relative.startsWith("vocab/")) {
        throw new Error(`invalid vocab deployment path: ${relative}`);
      }
      await copyFile(relative, manifest);
    }
  }
}

async function copySyntheticPack(manifest) {
  const packRoot = "reading/packs/synthetic";
  const manifestPath = `${packRoot}/manifest.json`;
  await copyFile(manifestPath, manifest);
  const pack = await readJson(path.join(ROOT, manifestPath));
  const copiedAssets = new Set();
  for (const paper of pack.papers || []) {
    const relative = safeRelativePath(paper.path);
    if (!relative.startsWith("papers/")) {
      throw new Error(`invalid synthetic paper path: ${relative}`);
    }
    const paperPath = `${packRoot}/${relative}`;
    await copyFile(paperPath, manifest);
    const paperData = await readJson(path.join(ROOT, paperPath));
    for (const asset of paperData.assets || []) {
      const assetRelative = safeRelativePath(asset.path);
      if (!assetRelative.startsWith("assets/")) {
        throw new Error(`invalid synthetic asset path: ${asset.path}`);
      }
      if (copiedAssets.has(assetRelative)) continue;
      copiedAssets.add(assetRelative);
      await copyFile(`${packRoot}/${assetRelative}`, manifest);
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
  for (const relative of [...APP_FILES, ...READING_SHELL_FILES]) {
    await copyFile(relative, manifest);
  }
  await copyContent(manifest);
  await copyPersonal(manifest);
  await copyVocab(manifest);
  await copySyntheticPack(manifest);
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
  } else {
    const copiedPrivateFile = manifest.some((item) =>
      item.path.startsWith("reading/packs/private/")
    );
    if (
      copiedPrivateFile ||
      (await exists(path.join(DIST, "reading/packs/private")))
    ) {
      throw new Error("public build contains private exam pack");
    }
  }
  const noJekyllBytes = Buffer.alloc(0);
  await fs.writeFile(path.join(DIST, ".nojekyll"), noJekyllBytes);
  manifest.push({
    path: ".nojekyll",
    bytes: noJekyllBytes.length,
    sha256: sha256(noJekyllBytes),
  });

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
