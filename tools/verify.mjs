#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");
const publicDistMode = process.argv.includes("--public-dist");
const READING_SHELL_FILES = [
  "reading/index.html",
  "reading/reader.html",
  "reading/pack.js",
  "reading/index.js",
  "reading/reader.js",
  "reading/styles.css",
  "reading/packs/config.json",
];
const READING_PART_TYPES = [
  "writing",
  "reading_cloze",
  "reading_matching",
  "reading_choice",
  "translation",
];

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

async function readJson(file) {
  return JSON.parse(await fs.readFile(file, "utf8"));
}

async function exists(file) {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

function safeRelativePath(value) {
  const normalized = String(value || "").replaceAll("\\", "/");
  if (
    !normalized ||
    normalized.startsWith("/") ||
    normalized.split("/").includes("..")
  ) {
    throw new Error(`unsafe asset path: ${value}`);
  }
  return normalized;
}

async function verifyFileList(root, files, failures, label) {
  let checked = 0;
  for (const item of files || []) {
    const relative = safeRelativePath(item.path);
    const absolute = path.resolve(root, relative);
    if (!absolute.startsWith(path.resolve(root) + path.sep)) {
      failures.push(`${label}: path escapes root: ${relative}`);
      continue;
    }
    if (!(await exists(absolute))) {
      failures.push(`${label}: missing ${relative}`);
      continue;
    }
    const bytes = await fs.readFile(absolute);
    const digest = sha256(bytes);
    if (bytes.length !== Number(item.bytes)) {
      failures.push(
        `${label}: size mismatch ${relative} (${bytes.length} != ${item.bytes})`
      );
    }
    if (digest !== String(item.sha256 || "").toLowerCase()) {
      failures.push(`${label}: sha256 mismatch ${relative}`);
    }
    checked += 1;
  }
  return checked;
}

async function verifyReadingSource(failures) {
  for (const relative of READING_SHELL_FILES) {
    if (!(await exists(path.join(ROOT, relative)))) {
      failures.push(`reading: missing ${relative}`);
    }
  }
  const manifestPath = path.join(
    ROOT,
    "reading/packs/synthetic/manifest.json"
  );
  const paperPath = path.join(
    ROOT,
    "reading/packs/synthetic/papers/synthetic-paper.json"
  );
  if (!(await exists(manifestPath)) || !(await exists(paperPath))) {
    failures.push("reading: synthetic pack is incomplete");
    return { papers: 0, parts: 0 };
  }
  const manifest = await readJson(manifestPath);
  const paper = await readJson(paperPath);
  if (manifest.schemaVersion !== 1 || manifest.kind !== "synthetic") {
    failures.push("reading: synthetic manifest is invalid");
  }
  if (paper.schemaVersion !== 1 || paper.id !== "synthetic-paper") {
    failures.push("reading: synthetic paper is invalid");
  }
  const partTypes = (paper.parts || []).map((part) => part.type);
  if (JSON.stringify(partTypes) !== JSON.stringify(READING_PART_TYPES)) {
    failures.push(`reading: synthetic part order=${JSON.stringify(partTypes)}`);
  }
  const ids = (paper.parts || []).map((part) => part.id);
  if (new Set(ids).size !== ids.length) {
    failures.push("reading: duplicate synthetic part ids");
  }
  const config = await readJson(
    path.join(ROOT, "reading/packs/config.json")
  );
  if (config.private !== false) {
    failures.push("reading: source pack config must default to private=false");
  }
  return {
    papers: manifest.papers?.length || 0,
    parts: partTypes.length,
    privateDefault: config.private,
  };
}

async function verifyPublicDist(failures) {
  const manifestPath = path.join(DIST, "deploy-manifest.json");
  if (!(await exists(manifestPath))) {
    failures.push("public dist: deploy-manifest.json is missing");
    return { checked: 0, privateExamPackIncluded: null };
  }
  const deployment = await readJson(manifestPath);
  if (deployment.privateExamPackIncluded !== false) {
    failures.push("public dist: private exam pack was included");
  }
  const checked = await verifyFileList(
    DIST,
    deployment.files,
    failures,
    "public dist"
  );
  for (const item of deployment.files || []) {
    const relative = safeRelativePath(item.path);
    if (!relative.startsWith("reading/")) continue;
    const allowed =
      READING_SHELL_FILES.includes(relative) ||
      relative === "reading/packs/config.json" ||
      relative.startsWith("reading/packs/synthetic/");
    if (!allowed || relative.startsWith("reading/packs/private/")) {
      failures.push(`public dist: unexpected reading file ${relative}`);
    }
  }
  const configPath = path.join(DIST, "reading/packs/config.json");
  if (await exists(configPath)) {
    const config = await readJson(configPath);
    if (config.private !== false) {
      failures.push("public dist: private pack config must be false");
    }
  }
  return {
    checked,
    privateExamPackIncluded: deployment.privateExamPackIncluded,
  };
}

async function main() {
  const failures = [];
  const release = await readJson(path.join(ROOT, "release.json"));
  const version = await readJson(path.join(ROOT, "version.json"));
  if (release.version !== version.version) {
    failures.push(
      `release version ${release.version} != version.json ${version.version}`
    );
  }
  const releaseChecked = await verifyFileList(
    ROOT,
    release.files,
    failures,
    "release"
  );

  const checksumPath = path.join(ROOT, "SHA256SUMS.txt");
  const checksumLines = (await fs.readFile(checksumPath, "utf8"))
    .split(/\r?\n/)
    .filter(Boolean);
  const releaseEntries = new Map(
    (release.files || []).map((item) => [item.path, item.sha256])
  );
  for (const line of checksumLines) {
    const match = line.match(/^([0-9a-f]{64})  (.+)$/i);
    if (!match) {
      failures.push(`SHA256SUMS: malformed line ${line}`);
      continue;
    }
    if (releaseEntries.get(match[2]) !== match[1].toLowerCase()) {
      failures.push(`SHA256SUMS: release mismatch ${match[2]}`);
    }
  }
  if (checksumLines.length !== (release.files || []).length) {
    failures.push(
      `SHA256SUMS: ${checksumLines.length} lines for ${(release.files || []).length} release files`
    );
  }

  const contentRoot = path.join(ROOT, "content");
  const contentManifest = await readJson(path.join(contentRoot, "manifest.json"));
  let contentChecked = 0;
  const ids = new Set();
  for (const pack of contentManifest.packs || []) {
    if (!pack.id || ids.has(pack.id)) {
      failures.push(`content: missing or duplicate pack id ${pack.id || ""}`);
      continue;
    }
    ids.add(pack.id);
    const packDir = path.join(contentRoot, pack.id);
    const packManifestPath = path.join(packDir, "manifest.json");
    const readerPath = path.join(packDir, "reader.html");
    if (!(await exists(packManifestPath)) || !(await exists(readerPath))) {
      failures.push(`content: ${pack.id} is incomplete`);
      continue;
    }
    const packManifest = await readJson(packManifestPath);
    if (packManifest.id !== pack.id) {
      failures.push(`content: ${pack.id} manifest id mismatch`);
    }
    const readerBytes = await fs.readFile(readerPath);
    const readerDigest = sha256(readerBytes);
    if (readerDigest !== String(pack.readerSha256 || "").toLowerCase()) {
      failures.push(`content: ${pack.id} reader sha256 mismatch`);
    }
    if (packManifest.readerSha256 !== pack.readerSha256) {
      failures.push(`content: ${pack.id} manifest/root reader sha mismatch`);
    }
    const expectedReader = `./${pack.id}/reader.html`;
    if (pack.readerUrl !== expectedReader) {
      failures.push(
        `content: ${pack.id} readerUrl ${pack.readerUrl} != ${expectedReader}`
      );
    }
    contentChecked += 1;
  }

  const expectedVocabPages = new Map([
    ["zhongkao", 1541],
    ["gaokao", 2212],
    ["cet4", 1985],
    ["cet6", 1092],
  ]);
  let vocabChecked = 0;
  let vocabCatalogWords = 0;
  let personalSeedWords = 0;
  let wordDetailWords = 0;
  let wordDetailDefinitions = 0;
  let wordDetailCollocations = 0;
  try {
    const vocabManifest = await readJson(path.join(ROOT, "vocab", "manifest.json"));
    if (!/^[0-9a-f]{40}$/i.test(String(vocabManifest.sourceCommit || ""))) {
      failures.push("vocab: source commit is invalid");
    }
    const vocabIds = new Set();
    for (const page of vocabManifest.pages || []) {
      if (!expectedVocabPages.has(page.id) || vocabIds.has(page.id)) {
        failures.push(`vocab: unexpected or duplicate page ${page.id || ""}`);
        continue;
      }
      vocabIds.add(page.id);
      for (const [key, expectedNetwork] of [
        ["path", "index.html"],
        ["manifestPath", "review_manifest.json"],
      ]) {
        const relative = safeRelativePath(page[key]);
        if (!relative.endsWith(expectedNetwork)) {
          failures.push(`vocab: ${page.id} ${key}=${relative}`);
          continue;
        }
        const absolute = path.resolve(ROOT, relative);
        const bytes = await fs.readFile(absolute);
        const expectedHash =
          key === "path" ? page.sha256 : page.manifestSha256;
        const expectedBytes =
          key === "path" ? page.bytes : page.manifestBytes;
        if (bytes.length !== Number(expectedBytes)) {
          failures.push(`vocab: ${page.id} ${key} size mismatch`);
        }
        if (sha256(bytes) !== String(expectedHash || "").toLowerCase()) {
          failures.push(`vocab: ${page.id} ${key} sha256 mismatch`);
        }
      }
      const reviewManifest = await readJson(
        path.join(ROOT, safeRelativePath(page.manifestPath))
      );
      if (reviewManifest.uniqueReviewWords !== expectedVocabPages.get(page.id)) {
        failures.push(
          `vocab: ${page.id} count ${reviewManifest.uniqueReviewWords}`
        );
      }
      if (page.uniqueWords !== reviewManifest.uniqueReviewWords) {
        failures.push(`vocab: ${page.id} manifest count mismatch`);
      }
      vocabChecked += 1;
    }
    if (vocabIds.size !== expectedVocabPages.size) {
      failures.push(`vocab: ${vocabIds.size}/4 pages present`);
    }

    const catalogPath = path.join(ROOT, "vocab", "catalog.json");
    const catalogBytes = await fs.readFile(catalogPath);
    if (catalogBytes.length !== Number(vocabManifest.catalogBytes)) {
      failures.push("vocab catalog: size mismatch");
    }
    if (sha256(catalogBytes) !== String(vocabManifest.catalogSha256 || "").toLowerCase()) {
      failures.push("vocab catalog: sha256 mismatch");
    }
    const catalog = JSON.parse(catalogBytes.toString("utf8"));
    if (!Array.isArray(catalog.categories) || catalog.categories.length !== 4) {
      failures.push("vocab catalog: expected four categories");
    } else {
      const categoryIds = new Set();
      const storageKeys = new Set();
      for (const category of catalog.categories) {
        if (!expectedVocabPages.has(category.id) || categoryIds.has(category.id)) {
          failures.push(`vocab catalog: unexpected category ${category.id || ""}`);
          continue;
        }
        categoryIds.add(category.id);
        if (category.wordCount !== expectedVocabPages.get(category.id)) {
          failures.push(`vocab catalog: ${category.id} word count mismatch`);
        }
        if (!String(category.storageKey || "").trim()) {
          failures.push(`vocab catalog: ${category.id} storage key missing`);
        } else if (storageKeys.has(category.storageKey)) {
          failures.push(`vocab catalog: duplicate storage key ${category.storageKey}`);
        } else {
          storageKeys.add(category.storageKey);
        }
      }
      if (categoryIds.size !== expectedVocabPages.size) {
        failures.push(`vocab catalog: ${categoryIds.size}/4 categories present`);
      }
    }
    if (!Array.isArray(catalog.words)) {
      failures.push("vocab catalog: words are missing");
    } else {
      vocabCatalogWords = catalog.words.length;
      if (vocabCatalogWords !== 6830) {
        failures.push(`vocab catalog: ${vocabCatalogWords}/6830 words`);
      }
      const wordIds = new Set();
      for (const word of catalog.words) {
        if (!word.id || wordIds.has(word.id)) {
          failures.push(`vocab catalog: duplicate or missing word ${word.id || ""}`);
          break;
        }
        wordIds.add(word.id);
        if (!expectedVocabPages.has(word.categoryId)) {
          failures.push(`vocab catalog: ${word.id} category=${word.categoryId}`);
          break;
        }
        if (!word.word || !Array.isArray(word.sourceNumbers)) {
          failures.push(`vocab catalog: ${word.id} metadata incomplete`);
          break;
        }
      }
    }

    const seedPath = path.join(
      ROOT,
      "personal",
      "seed-gaokao-855.json"
    );
    const seed = await readJson(seedPath);
    if (
      seed.schema !== 1 ||
      seed.id !== "kongzero-gaokao-uncertain-2026-12-04-v1" ||
      seed.categoryId !== "gaokao" ||
      seed.datasetVersion !== "gaokao-review-20261204-v1"
    ) {
      failures.push("personal seed: metadata mismatch");
    }
    if (
      String(seed.sourceSha256 || "").toLowerCase() !==
      "032e5bef77c0288140cd583ba3189e4ac5c2f2c333ec3431aec270d61f01f948"
    ) {
      failures.push("personal seed: source sha256 mismatch");
    }
    if (!Array.isArray(seed.words) || seed.words.length !== 855) {
      failures.push(`personal seed: ${seed.words?.length || 0}/855 words`);
    } else if (seed.wordCount !== seed.words.length) {
      failures.push("personal seed: wordCount mismatch");
    } else {
      personalSeedWords = seed.words.length;
      const seedKeys = new Set();
      const gaokaoWords = new Map(
        (catalog.words || [])
          .filter((word) => word.categoryId === "gaokao")
          .map((word) => [word.key, word])
      );
      for (const item of seed.words) {
        if (!item.key || seedKeys.has(item.key)) {
          failures.push(`personal seed: duplicate or missing key ${item.key || ""}`);
          break;
        }
        seedKeys.add(item.key);
        const catalogWord = gaokaoWords.get(item.key);
        if (!catalogWord) {
          failures.push(`personal seed: ${item.key} missing from gaokao catalog`);
          break;
        }
        if (
          JSON.stringify(item.sourceNumbers) !==
          JSON.stringify(catalogWord.sourceNumbers)
        ) {
          failures.push(`personal seed: ${item.key} source numbers mismatch`);
          break;
        }
      }
      if (seedKeys.size !== 855) {
        failures.push(`personal seed: ${seedKeys.size}/855 unique keys`);
      }
    }

    const detailsPath = path.join(ROOT, "personal", "word-details.json");
    const detailsBytes = await fs.readFile(detailsPath);
    const details = JSON.parse(detailsBytes.toString("utf8"));
    if (
      details.schema !== 1 ||
      details.wordCount !== 6830 ||
      !details.words ||
      typeof details.words !== "object" ||
      Array.isArray(details.words)
    ) {
      failures.push("word details: metadata or words object mismatch");
    } else {
      const detailKeys = Object.keys(details.words);
      wordDetailWords = detailKeys.length;
      if (wordDetailWords !== 6830) {
        failures.push(`word details: ${wordDetailWords}/6830 words`);
      }
      const catalogKeys = new Set((catalog.words || []).map((word) => word.key));
      for (const key of catalogKeys) {
        if (!details.words[key]) {
          failures.push(`word details: missing catalog key ${key}`);
          break;
        }
      }
      for (const [key, detail] of Object.entries(details.words)) {
        if (!detail || !String(detail.meaning || "").trim()) {
          failures.push(`word details: ${key} has no meaning`);
          break;
        }
        if (
          !Array.isArray(detail.collocations) ||
          detail.collocations.length > 4 ||
          detail.collocations.some(
            (item) =>
              !item ||
              typeof item.phrase !== "string" ||
              !item.phrase.trim()
          )
        ) {
          failures.push(`word details: ${key} has invalid collocations`);
          break;
        }
        wordDetailDefinitions += 1;
        wordDetailCollocations += detail.collocations.length;
      }
      if (wordDetailDefinitions !== 6830) {
        failures.push(
          `word details: ${wordDetailDefinitions}/6830 definitions`
        );
      }
    }
  } catch (error) {
    failures.push(`vocab: ${error?.message || error}`);
  }

  let readingSource = { papers: 0, parts: 0 };
  try {
    readingSource = await verifyReadingSource(failures);
  } catch (error) {
    failures.push(`reading: ${error?.message || error}`);
  }

  const publicDist = publicDistMode
    ? await verifyPublicDist(failures)
    : null;

  const report = {
    status: failures.length ? "FAIL" : "PASS",
    version: version.version,
    releaseFiles: releaseChecked,
    contentPacks: contentChecked,
    vocabPages: vocabChecked,
    vocabCatalogWords,
    personalSeedWords,
    wordDetailWords,
    wordDetailDefinitions,
    wordDetailCollocations,
    readingSource,
    publicDist,
    failures,
  };
  console.log(JSON.stringify(report, null, 2));
  return failures.length ? 1 : 0;
}

main().catch((error) => {
  console.error(error?.stack || error?.message || String(error));
  process.exit(1);
});
