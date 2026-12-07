import {
  ReadingPackError,
  displayTitle,
  examDateLabel,
  examLabel,
  loadPackIndex,
  paperLink,
  qualityLabel,
} from "./pack.js";

const statusNode = document.querySelector("#readingCatalogStatus");
const listNode = document.querySelector("#paperList");
const countNode = document.querySelector("#paperCount");

function setStatus(message, tone) {
  statusNode.textContent = message;
  statusNode.dataset.tone = tone;
}

function makeElement(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function renderPaper(paper, index) {
  const link = makeElement("a", "paper-card");
  link.href = paperLink(paper.id);
  link.dataset.paperOpen = paper.id;

  const date = makeElement(
    "span",
    "paper-date",
    examDateLabel(paper) || "日期待核"
  );
  const body = makeElement("span", "paper-card-body");
  body.append(
    makeElement("strong", "", displayTitle(paper)),
    makeElement(
      "small",
      "",
      `${examLabel(paper)} · ${paper.partCount || paper.parts?.length || 0} 个部分 · ${
        paper.questionCount || 0
      } 题`
    )
  );
  const meta = makeElement("span", "paper-card-side");
  if (index.mode === "synthetic") {
    meta.append(makeElement("span", "paper-kind", "合成演示"));
  }
  meta.append(makeElement("span", "", qualityLabel(paper.quality)));
  link.append(date, body, meta, makeElement("span", "paper-arrow", "→"));
  return link;
}

function renderEmpty(message) {
  const empty = makeElement("div", "reading-empty", message);
  listNode.replaceChildren(empty);
}

function errorStatus(error) {
  if (!(error instanceof ReadingPackError)) {
    return "内容包无法读取。请检查网络后重试。";
  }
  if (error.code === "PACK_MISSING") {
    return "内容包未安装。请按使用说明安装私用内容包。";
  }
  if (error.code === "NETWORK_UNAVAILABLE") {
    return "网络连接不可用，暂时无法读取内容包。";
  }
  if (error.code === "MANIFEST_INVALID" || error.code === "PACK_UNREADABLE") {
    return "内容包清单无法读取。请检查清单或重新安装。";
  }
  return "内容包无法读取。请检查清单或重新安装。";
}

async function init() {
  listNode.replaceChildren();
  try {
    const index = await loadPackIndex();
    document.body.dataset.packMode = index.mode;
    const papers = index.manifest.papers;
    countNode.textContent = `${papers.length} 套`;
    setStatus(
      index.mode === "private"
        ? "私用内容包已载入。当前设备可读取全部已安装试卷。"
        : "内容包未安装，当前显示合成演示内容；安装私用内容包后会自动切换。",
      index.mode === "private" ? "ready" : "demo"
    );
    delete statusNode.dataset.code;
    listNode.replaceChildren(...papers.map((paper) => renderPaper(paper, index)));
  } catch (error) {
    document.body.dataset.packMode = "missing";
    countNode.textContent = "0 套";
    renderEmpty("私用内容包尚未安装。");
    setStatus(errorStatus(error), "error");
    statusNode.dataset.code = error?.code || "UNKNOWN";
  }
}

init();
