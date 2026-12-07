#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { injectLearningSync } from "./reader-injection.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function arg(name, fallback = "") {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

function hasFlag(name) {
  return process.argv.includes(name);
}

function die(message) {
  console.error(`[词篇] ${message}`);
  process.exit(1);
}

async function exists(file) {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

async function readJson(file, fallback = null) {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch {
    return fallback;
  }
}

async function readTsv(file) {
  const raw = (await fs.readFile(file, "utf8")).replace(/^\uFEFF/, "");
  const lines = raw.split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return [];
  const header = lines[0].split("\t");
  return lines.slice(1).map((line) => {
    const values = line.split("\t");
    return Object.fromEntries(header.map((key, index) => [key, values[index] ?? ""]));
  });
}

async function readFirstArticleFromGuide(file) {
  try {
    const text = await fs.readFile(file, "utf8");
    const match = text.match(/^\s*-\s*\d+\.\s*`?[A-Z]\d+`?\s*[—-]\s*(.+?)\s*$/m);
    return match ? { title: match[1].trim() } : {};
  } catch {
    return {};
  }
}

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function safeId(value) {
  return String(value || "")
    .trim()
    .replace(/[^\w.-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function dateValue(value) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value || "")) return value;
  return new Date().toISOString().slice(0, 10);
}

function fallbackSummary(meta) {
  if (!meta) return "今天的词汇已经整理成主题文章、长难句和练习。";
  return `A/B/C 分层：${meta.tiers?.A ?? 0} / ${meta.tiers?.B ?? 0} / ${meta.tiers?.C ?? 0}。先读文章，再处理卡住的句子。`;
}

function injectPwaHomeLink(html) {
  if (html.includes('data-cipian-home="true"')) return html;

  const brandPattern =
    /<div class="brand"><strong>Daily Reading<\/strong><span id="batchLabel"><\/span><\/div>/;
  if (!brandPattern.test(html)) {
    throw new Error("无法注入返回首页入口：阅读器顶栏结构不匹配");
  }

  const homeMarkup = [
    '<a class="brand home-link" data-cipian-home="true" href="../../" title="返回词篇首页" aria-label="返回词篇首页">',
    '<svg class="home-icon" viewBox="0 0 24 24" aria-hidden="true">',
    '<path d="M3 10.8 12 3l9 7.8v9.2a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
    "</svg>",
    "<strong>词篇</strong>",
    '<span id="batchLabel"></span>',
    "</a>",
  ].join("");

  const homeStyles = `
/* 词篇 PWA：固定返回应用首页，不依赖浏览器主页键。 */
.brand.home-link {
  margin-left: -6px;
  padding: 5px 8px 5px 4px;
  color: inherit;
  text-decoration: none;
  border-radius: 10px;
  transition: background-color .18s ease;
}
.brand.home-link:hover { background: var(--paper-2); }
.brand.home-link:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.home-icon {
  width: 20px;
  height: 20px;
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}
@media (max-width: 620px) {
  .brand.home-link { gap: 6px; padding-right: 2px; }
  .home-icon { width: 18px; height: 18px; }
}
`;

  return html
    .replace(brandPattern, homeMarkup)
    .replace("</style>", `${homeStyles}</style>`);
}

function injectMobileTypography(html) {
  if (html.includes('data-cipian-mobile-type="true"')) return html;

  const mobileTypography = `
/* 词篇 PWA：手机端采用克制的标题层级，避免标题占满整屏。 */
/* data-cipian-mobile-type="true" */
@media (max-width: 620px) {
  .main { padding-inline: 12px; }
  .hero { padding: 23px 20px 21px; border-radius: 19px; }
  .hero .eyebrow { font-size: .66rem; line-height: 1.45; }
  .hero h1 {
    margin: 11px 0 12px;
    font-size: clamp(1.7rem, 7.8vw, 2.15rem);
    line-height: 1.13;
    letter-spacing: -.028em;
  }
  .hero::after { right: 13px; bottom: -15px; font-size: 5.2rem; }
  .hero p { font-size: .91rem; line-height: 1.72; }
  .stats { gap: 7px; margin-top: 18px; }
  .stat { min-width: 84px; padding: 8px 10px; }
  .stat strong { font-size: 1.05rem; }
  .stat span { font-size: .67rem; }
  .hero-actions { gap: 7px; margin-top: 17px; }
  .hero-actions > * { padding: 9px 12px; font-size: .82rem; }
  .article-overview { margin-top: 20px; padding: 16px; border-radius: 16px; }
  .overview-head h2,
  .section-head h2 { font-size: 1.35rem; }
  .section-head { margin: 32px 0 14px; }
  .article { padding: 20px 17px; border-radius: 17px; }
  .article-head h2 {
    margin-top: 3px;
    font-size: clamp(1.3rem, 5.6vw, 1.62rem);
    line-height: 1.2;
    letter-spacing: -.018em;
  }
  .article-id { font-size: .72rem; }
  .thesis { font-size: .86rem; }
  .intro { margin: 14px 0 19px; padding: 12px 13px; font-size: .9rem; }
  .pair-en { font-size: 16px; line-height: 1.72; }
  .pair-zh { font-size: .88rem; line-height: 1.72; }
  .long-top h3 { font-size: 1.12rem; }
}
`;

  return html.replace("</style>", `${mobileTypography}</style>`);
}

async function main() {
  const packArg = arg("--pack");
  if (!packArg) {
    die("缺少 --pack。示例：node tools/ingest-pack.mjs --pack \"E:\\Learning\\English\\00_学习包_20261129_645词\" --date 2026-12-04");
  }

  const pack = path.resolve(packArg);
  const reader = path.join(pack, "10_全部文章_交互阅读.html");
  if (!(await exists(reader))) die(`找不到阅读器：${reader}`);
  if (!(await exists(path.join(pack, "09_发布清单.json")))) {
    die("这不是完整的词篇学习包：缺少 09_发布清单.json");
  }

  const date = dateValue(arg("--date"));
  const report = await readJson(path.join(pack, "08_校验报告.json"), {});
  const words = await readTsv(path.join(pack, "05_词表.tsv"));
  const briefsPath = path.join(pack, "article_briefs.tsv");
  const articles = (await exists(briefsPath))
    ? await readTsv(briefsPath)
    : [await readFirstArticleFromGuide(path.join(pack, "00_先看这里.md"))];
  const wordCount = Number(report.words || words.length || 0);
  const id = safeId(arg("--id") || `${date}-${wordCount || "daily"}`);
  if (!id) die("内容包 id 无效");

  const contentRoot = path.resolve(ROOT, "content");
  const targetDir = path.join(contentRoot, id);
  if (await exists(targetDir)) {
    if (!hasFlag("--force")) die(`内容包已存在：${targetDir}。需要覆盖请加 --force`);
    await fs.rm(targetDir, { recursive: true, force: true });
  }
  await fs.mkdir(targetDir, { recursive: true });

  const readerHtml = await fs.readFile(reader, "utf8");
  const readerBytes = Buffer.from(
    injectLearningSync(
      injectMobileTypography(injectPwaHomeLink(readerHtml))
    ).replaceAll("\r\n", "\n"),
    "utf8"
  );
  const readerName = "reader.html";
  await fs.writeFile(path.join(targetDir, readerName), readerBytes);
  const digest = sha256(readerBytes);

  const firstArticle = articles[0] || {};
  const sampleWords = words
    .filter((row) => row.word)
    .slice(0, 12)
    .map((row) => row.word);

  const packManifest = {
    id,
    date,
    title: firstArticle.title || "今日阅读",
    summary: fallbackSummary(report),
    wordCount,
    articleCount: Number(report.articles || articles.length || 0),
    longSentenceCount: Number(report.sentences || 0),
    questionCount: Number(report.questions || 0),
    tiers: report.tiers || {},
    sampleWords,
    readerUrl: `./${id}/${readerName}`,
    readerSha256: digest,
    sourcePack: path.basename(pack),
    createdAt: new Date().toISOString(),
  };

  await fs.writeFile(
    path.join(targetDir, "manifest.json"),
    `${JSON.stringify(packManifest, null, 2)}\n`,
    "utf8"
  );

  const manifestPath = path.join(contentRoot, "manifest.json");
  const rootManifest = await readJson(manifestPath, {
    schema: 1,
    channel: "stable",
    updatedAt: "",
    packs: [],
  });
  rootManifest.schema = 1;
  rootManifest.channel = "stable";
  rootManifest.updatedAt = new Date().toISOString();
  rootManifest.packs = [
    packManifest,
    ...(Array.isArray(rootManifest.packs)
      ? rootManifest.packs.filter((item) => item.id !== packManifest.id)
      : []),
  ].sort((left, right) => String(right.date).localeCompare(String(left.date)));
  await fs.writeFile(manifestPath, `${JSON.stringify(rootManifest, null, 2)}\n`, "utf8");

  console.log(JSON.stringify({
    status: "INGESTED",
    pack: packManifest,
    contentManifest: manifestPath,
    readerSha256: digest,
  }, null, 2));
}

main().catch((error) => die(error?.stack || error?.message || String(error)));
