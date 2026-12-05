#!/usr/bin/env node
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUTPUT = path.join(ROOT, "vocab");
const SOURCE_REPOSITORY = "https://github.com/arunguptan/cipian-vocab-review";
const PAGES = [
  {
    id: "zhongkao",
    title: "中考基础摸底",
    label: "中考基础",
    level: "中考",
    sourceDirectory: ".",
    expectedWords: 1541,
  },
  {
    id: "gaokao",
    title: "高考增量摸底",
    label: "高考增量",
    level: "高考",
    sourceDirectory: "gaokao",
    expectedWords: 2212,
  },
  {
    id: "cet4",
    title: "四级增量摸底",
    label: "四级增量",
    level: "四级",
    sourceDirectory: "cet4",
    expectedWords: 1985,
  },
  {
    id: "cet6",
    title: "六级增量摸底",
    label: "六级增量",
    level: "六级",
    sourceDirectory: "cet6",
    expectedWords: 1092,
  },
];

function option(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1]
    ? path.resolve(process.argv[index + 1])
    : fallback;
}

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function parseReviewCatalog(sourceHtml, page) {
  const html = sourceHtml.toString("utf8");
  const datasetMatch = html.match(
    /const DATASET_VERSION = ("(?:[^"\\]|\\.)*");/
  );
  const wordsMatch = html.match(
    /const WORDS = (\[.*?\]);\r?\n\s*const STORAGE_KEY = ("(?:[^"\\]|\\.)*") \+ DATASET_VERSION;/s
  );
  if (!datasetMatch || !wordsMatch) {
    throw new Error(`${page.id}: embedded review data is missing`);
  }

  const datasetVersion = JSON.parse(datasetMatch[1]);
  const storagePrefix = JSON.parse(wordsMatch[2]);
  const sourceWords = JSON.parse(wordsMatch[1]);
  if (sourceWords.length !== page.expectedWords) {
    throw new Error(
      `${page.id}: expected ${page.expectedWords} embedded words, got ${sourceWords.length}`
    );
  }

  const words = sourceWords.map((item) => {
    if (!item.key || !item.display || !Array.isArray(item.numbers)) {
      throw new Error(`${page.id}: malformed embedded word`);
    }
    return {
      id: `${page.id}:${item.key}`,
      key: item.key,
      word: item.display,
      categoryId: page.id,
      sourceNumbers: item.numbers,
    };
  });

  return {
    category: {
      id: page.id,
      title: page.title,
      label: page.label,
      level: page.level,
      path: `vocab/${page.id}/index.html`,
      storageKey: `${storagePrefix}${datasetVersion}`,
      datasetVersion,
      wordCount: words.length,
    },
    words,
  };
}

async function copyPage(sourceRoot, page) {
  const sourceDir = path.join(sourceRoot, page.sourceDirectory);
  const outputDir = path.join(OUTPUT, page.id);
  const sourceHtml = path.join(sourceDir, "index.html");
  const sourceManifest = path.join(sourceDir, "review_manifest.json");
  const sourceHtmlBytes = await fs.readFile(sourceHtml);
  const sourceManifestBytes = await fs.readFile(sourceManifest);
  const manifest = JSON.parse(sourceManifestBytes.toString("utf8"));
  const reviewCatalog = parseReviewCatalog(sourceHtmlBytes, page);

  if (manifest.uniqueReviewWords !== page.expectedWords) {
    throw new Error(
      `${page.id}: expected ${page.expectedWords} words, got ${manifest.uniqueReviewWords}`
    );
  }
  if (!sourceHtmlBytes.includes(Buffer.from('new URLSearchParams(location.search).get("embed") === "1"'))) {
    throw new Error(`${page.id}: embedded-mode runtime is missing`);
  }

  await fs.mkdir(outputDir, { recursive: true });
  await fs.writeFile(path.join(outputDir, "index.html"), sourceHtmlBytes);
  await fs.writeFile(path.join(outputDir, "review_manifest.json"), sourceManifestBytes);

  return {
    id: page.id,
    title: page.title,
    path: `vocab/${page.id}/index.html`,
    manifestPath: `vocab/${page.id}/review_manifest.json`,
    bytes: sourceHtmlBytes.length,
    sha256: sha256(sourceHtmlBytes),
    manifestBytes: sourceManifestBytes.length,
    manifestSha256: sha256(sourceManifestBytes),
    version: manifest.version,
    uniqueWords: manifest.uniqueReviewWords,
    ...reviewCatalog,
  };
}

async function main() {
  const sourceRoot = option(
    "--source",
    path.resolve(ROOT, "..", "cipian-vocab-review")
  );
  const sourceStats = await fs.stat(sourceRoot).catch(() => null);
  if (!sourceStats?.isDirectory()) {
    throw new Error(`review source is missing: ${sourceRoot}`);
  }

  const sourceCommit = execFileSync(
    "git",
    ["-C", sourceRoot, "rev-parse", "HEAD"],
    { encoding: "utf8" }
  ).trim();
  const sourceChanges = execFileSync(
    "git",
    [
      "-C",
      sourceRoot,
      "status",
      "--porcelain",
      "--",
      ...PAGES.flatMap((page) => [
        path.join(page.sourceDirectory, "index.html"),
        path.join(page.sourceDirectory, "review_manifest.json"),
      ]),
    ],
    { encoding: "utf8" }
  ).trim();
  if (sourceChanges) {
    throw new Error(`review source has uncommitted page changes:\n${sourceChanges}`);
  }

  await fs.rm(OUTPUT, { recursive: true, force: true });
  await fs.mkdir(OUTPUT, { recursive: true });
  const pages = [];
  const categories = [];
  const words = [];
  for (const page of PAGES) {
    const { category, words: pageWords, ...pageManifest } = await copyPage(
      sourceRoot,
      page
    );
    pages.push(pageManifest);
    categories.push(category);
    words.push(...pageWords);
  }

  const wordIds = new Set();
  for (const word of words) {
    if (wordIds.has(word.id)) {
      throw new Error(`duplicate catalog word: ${word.id}`);
    }
    wordIds.add(word.id);
  }

  const catalog = {
    schema: 1,
    sourceRepository: SOURCE_REPOSITORY,
    sourceCommit,
    categories,
    words,
  };
  const catalogBytes = Buffer.from(`${JSON.stringify(catalog, null, 2)}\n`, "utf8");
  await fs.writeFile(path.join(OUTPUT, "catalog.json"), catalogBytes);

  const manifest = {
    schema: 1,
    sourceRepository: SOURCE_REPOSITORY,
    sourceCommit,
    catalogPath: "vocab/catalog.json",
    catalogBytes: catalogBytes.length,
    catalogSha256: sha256(catalogBytes),
    pages,
  };
  await fs.writeFile(
    path.join(OUTPUT, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8"
  );
  console.log(JSON.stringify({
    status: "SYNCED",
    sourceCommit,
    output: OUTPUT,
    pages: pages.map(({ id, uniqueWords }) => ({ id, uniqueWords })),
    catalogWords: words.length,
  }, null, 2));
}

main().catch((error) => {
  console.error(error?.stack || error?.message || String(error));
  process.exit(1);
});
