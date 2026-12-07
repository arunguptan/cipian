#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");
const probeRoot = path.join(DIST, "reading/packs/private");
const probes = [
  path.join(probeRoot, "leak-passage.txt"),
  path.join(probeRoot, "leak-answer.json"),
  path.join(probeRoot, "leak-image.png"),
  path.join(DIST, "content/privacy-probe-answer.json"),
];

function verifyPublicDist() {
  return spawnSync(
    process.execPath,
    [path.join(ROOT, "tools/verify.mjs"), "--public-dist"],
    {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
    }
  );
}

async function cleanup() {
  for (const file of probes) {
    await fs.rm(file, { force: true });
  }
  await fs.rm(probeRoot, { recursive: true, force: true });
}

async function main() {
  await fs.access(DIST);
  await cleanup();
  try {
    await fs.mkdir(probeRoot, { recursive: true });
    await fs.writeFile(probes[0], "private passage", "utf8");
    await fs.writeFile(probes[1], '{"answer":"private"}', "utf8");
    await fs.writeFile(probes[2], Buffer.from("not-a-real-image"));
    await fs.writeFile(probes[3], '{"answer":"private"}', "utf8");

    const injected = verifyPublicDist();
    if (injected.status === 0) {
      throw new Error("privacy guard accepted injected private files");
    }
    const output = `${injected.stdout || ""}\n${injected.stderr || ""}`;
    for (const expected of [
      "public dist: file outside allowlist reading/packs/private/leak-passage.txt",
      "public dist: file outside allowlist reading/packs/private/leak-answer.json",
      "public dist: file outside allowlist reading/packs/private/leak-image.png",
      "public dist: file outside allowlist content/privacy-probe-answer.json",
    ]) {
      if (!output.includes(expected)) {
        throw new Error(`privacy guard missed expected failure: ${expected}`);
      }
    }

    await cleanup();
    const clean = verifyPublicDist();
    if (clean.status !== 0) {
      throw new Error(
        `public build did not return to PASS after cleanup: ${clean.stdout || clean.stderr}`
      );
    }
    console.log(
      JSON.stringify(
        {
          status: "PASS",
          injectedFiles: probes.length,
          guardRejectedInjection: true,
          cleanBuildPassed: true,
        },
        null,
        2
      )
    );
  } finally {
    await cleanup();
  }
}

main().catch((error) => {
  console.error(`[词篇] ${error?.stack || error?.message || error}`);
  process.exit(1);
});
