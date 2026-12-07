const PRIVATE_MANIFEST = "./packs/private/manifest.json";
const SYNTHETIC_MANIFEST = "./packs/synthetic/manifest.json";
const PACK_CONFIG = "./packs/config.json";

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

async function fetchJson(url, missingMessage) {
  let response;
  try {
    response = await fetch(url, { cache: "no-store" });
  } catch {
    throw new ReadingPackError("PACK_MISSING", missingMessage);
  }
  if (response.status === 404) {
    throw new ReadingPackError("PACK_MISSING", missingMessage);
  }
  if (!response.ok) {
    throw new ReadingPackError("PACK_UNREADABLE", `内容包请求失败：${response.status}`);
  }
  try {
    return await response.json();
  } catch {
    throw new ReadingPackError("MANIFEST_INVALID", "内容包不是有效的 JSON。");
  }
}

function validateManifest(manifest, expectedMode) {
  if (manifest?.schemaVersion !== 1 || !Array.isArray(manifest.papers)) {
    throw new ReadingPackError("MANIFEST_INVALID", "内容包清单格式无效。");
  }
  if (manifest.kind !== expectedMode) {
    throw new ReadingPackError("MANIFEST_INVALID", "内容包类型与加载模式不一致。");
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
      const manifest = await fetchJson(item.url, "内容包未安装。");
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
  const paper = await fetchJson(paperUrl.href, "试卷文件缺失。");
  if (
    paper?.schemaVersion !== 1 ||
    paper.id !== paperId ||
    !Array.isArray(paper.parts)
  ) {
    throw new ReadingPackError("PAPER_INVALID", "试卷格式无效。");
  }
  return paper;
}

export function paperIdFromHash() {
  const value = location.hash.replace(/^#/, "");
  return new URLSearchParams(value).get("paper") || "";
}

export function paperLink(paperId, index) {
  const params = new URLSearchParams();
  if (requestedMode()) params.set("pack", requestedMode());
  const query = params.toString();
  return `./reader.html${query ? `?${query}` : ""}#paper=${encodeURIComponent(paperId)}`;
}

export function examLabel(paper) {
  const exam = paper.exam || {};
  const month = exam.session ? `${exam.session} 月` : "";
  return `${exam.year || ""} 年${month ? ` ${month}` : ""} · 第 ${exam.set || 1} 套`;
}

export function displayTitle(paper) {
  return paper.title || `${examLabel(paper)} 六级真题`;
}
