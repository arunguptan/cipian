const PRIVATE_MANIFEST = "./packs/private/manifest.json";
const SYNTHETIC_MANIFEST = "./packs/synthetic/manifest.json";
const PACK_CONFIG = "./packs/config.json";
const QUALITY_LABELS = Object.freeze({
  clean_text: "干净文本",
  noisy_text: "噪声文本",
  mixed_scan: "混合扫描",
  ocr: "OCR 文本",
  reflowed_source: "网页重排",
});
const KNOWN_PART_TYPES = new Set([
  "writing",
  "reading_cloze",
  "reading_matching",
  "reading_choice",
  "translation",
]);

export class ReadingPackError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ReadingPackError";
    this.code = code;
  }
}

function requestedMode() {
  const mode = new URLSearchParams(location.search).get("pack");
  return ["private", "synthetic", "missing"].includes(mode) ? mode : "";
}

async function fetchJson(
  url,
  {
    missingCode = "PACK_MISSING",
    missingMessage = "内容包未安装。",
    invalidCode = "PACK_INVALID",
    invalidMessage = "内容包不是有效的 JSON。",
  } = {}
) {
  let response;
  try {
    response = await fetch(url, { cache: "no-store" });
  } catch {
    throw new ReadingPackError("NETWORK_UNAVAILABLE", "网络连接失败，暂时无法读取内容。");
  }
  if (response.status === 404) {
    throw new ReadingPackError(missingCode, missingMessage);
  }
  if (!response.ok) {
    throw new ReadingPackError("PACK_UNREADABLE", `内容包请求失败：${response.status}`);
  }
  try {
    return await response.json();
  } catch {
    throw new ReadingPackError(invalidCode, invalidMessage);
  }
}

function validateManifest(manifest, expectedMode) {
  if (
    manifest?.schemaVersion !== 1 ||
    !Array.isArray(manifest.papers) ||
    manifest.papers.length === 0
  ) {
    throw new ReadingPackError("MANIFEST_INVALID", "内容包清单格式无效。");
  }
  if (manifest.kind !== expectedMode) {
    throw new ReadingPackError("MANIFEST_INVALID", "内容包类型与加载模式不一致。");
  }
  for (const paper of manifest.papers) {
    if (
      !paper?.id ||
      !paper.path ||
      !paper.exam?.year ||
      !paper.exam?.session ||
      !paper.exam?.set
    ) {
      throw new ReadingPackError("MANIFEST_INVALID", "内容包清单缺少试卷元数据。");
    }
  }
}

function candidate(mode) {
  return mode === "private"
    ? { mode, url: PRIVATE_MANIFEST }
    : { mode, url: SYNTHETIC_MANIFEST };
}

async function readPackConfig() {
  try {
    const response = await fetch(PACK_CONFIG, { cache: "no-store" });
    if (!response.ok) return { private: false };
    const config = await response.json();
    return { private: config?.private === true };
  } catch {
    return { private: false };
  }
}

export async function loadPackIndex() {
  const mode = requestedMode();
  if (mode === "missing") {
    throw new ReadingPackError("PACK_MISSING", "内容包未安装。");
  }
  let candidates;
  if (mode === "private" || mode === "synthetic") {
    candidates = [candidate(mode)];
  } else {
    const config = await readPackConfig();
    candidates = config.private
      ? [candidate("private"), candidate("synthetic")]
      : [candidate("synthetic")];
  }

  let lastError = null;
  for (const item of candidates) {
    try {
      const manifest = await fetchJson(item.url, {
        missingCode: "PACK_MISSING",
        missingMessage: "内容包未安装。",
        invalidCode: "MANIFEST_INVALID",
        invalidMessage: "内容包清单不是有效的 JSON。",
      });
      validateManifest(manifest, item.mode);
      const manifestUrl = new URL(item.url, location.href);
      return {
        mode: item.mode,
        manifest,
        manifestUrl: manifestUrl.href,
        baseUrl: new URL(".", manifestUrl).href,
      };
    } catch (error) {
      lastError = error;
      if (mode === "private" || error.code !== "PACK_MISSING") break;
    }
  }
  throw lastError || new ReadingPackError("PACK_MISSING", "内容包未安装。");
}

export async function loadPaper(index, paperId) {
  const paperSummary = index.manifest.papers.find((paper) => paper.id === paperId);
  if (!paperSummary) {
    throw new ReadingPackError("PAPER_MISSING", "没有找到这套试卷。");
  }
  const paperUrl = new URL(paperSummary.path, index.baseUrl);
  const paper = await fetchJson(paperUrl.href, {
    missingCode: "PAPER_MISSING",
    missingMessage: "试卷文件缺失。",
    invalidCode: "PAPER_INVALID",
    invalidMessage: "试卷文件不是有效的 JSON。",
  });
  if (
    paper?.schemaVersion !== 1 ||
    paper.id !== paperId ||
    !Array.isArray(paper.parts) ||
    paper.parts.length === 0
  ) {
    throw new ReadingPackError("PAPER_INVALID", "试卷格式无效。");
  }
  const assets = paper.assets ?? [];
  if (!Array.isArray(assets)) {
    throw new ReadingPackError("PAPER_INVALID", "试卷资源列表格式无效。");
  }
  const assetIds = new Set();
  for (const asset of assets) {
    if (
      !asset?.id ||
      assetIds.has(asset.id) ||
      !asset.path ||
      typeof asset.alt !== "string"
    ) {
      throw new ReadingPackError("PAPER_INVALID", "试卷包含无效的图片资源。");
    }
    assetIds.add(asset.id);
  }
  const partIds = new Set();
  for (const part of paper.parts) {
    if (
      !part?.id ||
      partIds.has(part.id) ||
      !KNOWN_PART_TYPES.has(part.type)
    ) {
      throw new ReadingPackError("PAPER_INVALID", "试卷包含无效的题型部分。");
    }
    partIds.add(part.id);
    if (part.assetIds !== undefined) {
      if (
        !Array.isArray(part.assetIds) ||
        part.assetIds.some((assetId) => !assetIds.has(assetId))
      ) {
        throw new ReadingPackError("PAPER_INVALID", "试卷引用了不存在的图片资源。");
      }
    }
  }
  return {
    paper,
    baseUrl: index.baseUrl,
  };
}

export function paperIdFromHash() {
  const value = location.hash.replace(/^#/, "");
  return new URLSearchParams(value).get("paper") || "";
}

export function paperLink(paperId) {
  const params = new URLSearchParams();
  if (requestedMode()) params.set("pack", requestedMode());
  const query = params.toString();
  return `./reader.html${query ? `?${query}` : ""}#paper=${encodeURIComponent(paperId)}`;
}

export function examDateLabel(paper) {
  const exam = paper.exam || {};
  if (!exam.year) return "";
  return `${exam.year}.${String(exam.session || "").padStart(2, "0")}`;
}

export function examLabel(paper) {
  const exam = paper.exam || {};
  const month = exam.session ? `${exam.session} 月` : "";
  return `${exam.year || ""} 年${month ? ` ${month}` : ""} · 第 ${exam.set || 1} 套`;
}

export function displayTitle(paper) {
  return paper.title || `${examLabel(paper)} 六级真题`;
}

export function qualityLabel(value) {
  return QUALITY_LABELS[value] || "质量未标记";
}
