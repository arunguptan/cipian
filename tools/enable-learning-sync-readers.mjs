#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { injectLearningSync } from "./reader-injection.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONTENT_ROOT = path.join(ROOT, "content");

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

async function main() {
  const rootManifestPath = path.join(CONTENT_ROOT, "manifest.json");
  const rootManifest = JSON.parse(await fs.readFile(rootManifestPath, "utf8"));
  const results = [];

  for (const pack of rootManifest.packs || []) {
    const packDir = path.join(CONTENT_ROOT, pack.id);
    const readerPath = path.join(packDir, "reader.html");
    const packManifestPath = path.join(packDir, "manifest.json");
    const packManifest = JSON.parse(await fs.readFile(packManifestPath, "utf8"));
    const before = await fs.readFile(readerPath, "utf8");
    const after = injectLearningSync(before).replaceAll("\r\n", "\n");
    const bytes = Buffer.from(after, "utf8");
    const changed = bytes.toString("utf8") !== before;
    if (changed) await fs.writeFile(readerPath, bytes);
    const digest = sha256(bytes);
    packManifest.readerSha256 = digest;
    pack.readerSha256 = digest;
    await fs.writeFile(
      packManifestPath,
      `${JSON.stringify(packManifest, null, 2)}\n`,
      "utf8"
    );
    results.push({
      id: pack.id,
      changed,
      readerSha256: digest,
      bytes: bytes.length,
    });
  }

  rootManifest.updatedAt = new Date().toISOString();
  await fs.writeFile(
    rootManifestPath,
    `${JSON.stringify(rootManifest, null, 2)}\n`,
    "utf8"
  );
  console.log(JSON.stringify({
    status: "READERS_UPDATED",
    packs: results,
  }, null, 2));
}

main().catch((error) => {
  console.error(error?.stack || error?.message || String(error));
  process.exit(1);
});
