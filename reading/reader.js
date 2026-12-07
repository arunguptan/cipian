import {
  ReadingPackError,
  displayTitle,
  examLabel,
  loadPackIndex,
  loadPaper,
  paperIdFromHash,
  qualityLabel,
} from "./pack.js";

const paperTitleNode = document.querySelector("#paperTitle");
const paperExamNode = document.querySelector("#paperExam");
const paperQualityNode = document.querySelector("#paperQuality");
const statusNode = document.querySelector("#readerStatus");
const partNavNode = document.querySelector("#partNav");
const partsNode = document.querySelector("#paperParts");
const readerShellNode = document.querySelector(".reading-reader-shell");
const readerToolsNode = document.querySelector("#readerTools");
const fontSmallerNode = document.querySelector("#fontSmaller");
const fontLargerNode = document.querySelector("#fontLarger");
const fontResetNode = document.querySelector("#fontReset");
const FONT_STEPS = [16, 17, 18, 19, 20, 21];

function makeElement(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function setStatus(message, tone) {
  statusNode.textContent = message;
  statusNode.dataset.tone = tone;
  statusNode.hidden = !message;
}

function computedExamFontSize() {
  const value = Number.parseFloat(
    getComputedStyle(readerShellNode).getPropertyValue("--exam-font-size")
  );
  return Number.isFinite(value) ? value : 18;
}

function syncFontControls(size) {
  readerShellNode.dataset.fontSize = String(size);
  fontSmallerNode.disabled = size <= FONT_STEPS[0];
  fontLargerNode.disabled = size >= FONT_STEPS[FONT_STEPS.length - 1];
}

function applyExamFontSize(size) {
  const next = Math.min(
    FONT_STEPS[FONT_STEPS.length - 1],
    Math.max(FONT_STEPS[0], Math.round(size))
  );
  readerShellNode.style.setProperty("--exam-font-size", `${next}px`);
  syncFontControls(next);
}

function stepExamFont(direction) {
  const inlineSize = Number.parseFloat(
    readerShellNode.style.getPropertyValue("--exam-font-size")
  );
  const current = Number.isFinite(inlineSize) ? inlineSize : computedExamFontSize();
  const next =
    direction > 0
      ? FONT_STEPS.find((step) => step > current)
      : [...FONT_STEPS].reverse().find((step) => step < current);
  if (next) applyExamFontSize(next);
}

function resetExamFont() {
  readerShellNode.style.removeProperty("--exam-font-size");
  syncFontControls(computedExamFontSize());
}

function showReaderTools() {
  readerToolsNode.hidden = false;
  syncFontControls(computedExamFontSize());
}

function appendParagraphs(parent, paragraphs = [], className = "exam-passage") {
  const body = makeElement("div", className);
  for (const paragraph of paragraphs) {
    body.append(makeElement("p", "", paragraph));
  }
  parent.append(body);
  return body;
}

function appendInstruction(parent, lines = []) {
  if (!lines.length) return;
  const instructions = makeElement("div", "exam-instructions");
  for (const line of lines) instructions.append(makeElement("p", "", line));
  parent.append(instructions);
}

function appendQuestion(parent, question) {
  const item = makeElement("div", "exam-question");
  item.append(
    makeElement("p", "exam-question-prompt", `${question.number}. ${question.prompt}`)
  );
  const options = makeElement("div", "exam-options");
  for (const option of question.options || []) {
    options.append(
      makeElement("span", "exam-option", `${option.label}) ${option.text}`)
    );
  }
  item.append(options);
  parent.append(item);
}

function appendAsset(parent, asset, baseUrl) {
  const figure = makeElement("figure", "exam-figure");
  const decorative = asset.alt === "";
  if (decorative) figure.classList.add("is-decorative");
  const image = document.createElement("img");
  image.src = new URL(asset.path, baseUrl).href;
  image.alt = asset.alt;
  image.loading = "eager";
  image.decoding = "async";
  if (asset.width) image.width = Number(asset.width);
  if (asset.height) image.height = Number(asset.height);
  figure.append(image);
  if (!decorative && asset.caption) {
    figure.append(makeElement("figcaption", "exam-figure-caption", asset.caption));
  }
  parent.append(figure);
}

function appendAssets(parent, part, context) {
  for (const assetId of part.assetIds || []) {
    const asset = context.assets.get(assetId);
    if (asset) appendAsset(parent, asset, context.baseUrl);
  }
}

function renderWriting(part, context) {
  const section = makeElement("section", "exam-part");
  section.dataset.partType = part.type;
  section.id = part.id;
  section.append(
    makeElement("span", "exam-part-kicker", part.label || "Writing"),
    makeElement("h2", "exam-part-title", part.title || "Writing")
  );
  const column = makeElement("div", "exam-column");
  appendInstruction(column, part.instructions);
  if (part.prompt) column.append(makeElement("p", "writing-prompt", part.prompt));
  if (part.wordLimit) {
    column.append(makeElement("p", "exam-note", `Word limit: ${part.wordLimit}`));
  }
  const requirements = makeElement("ul", "exam-requirements");
  for (const requirement of part.requirements || []) {
    requirements.append(makeElement("li", "", requirement));
  }
  if (requirements.childElementCount) column.append(requirements);
  appendAssets(column, part, context);
  section.append(column);
  return section;
}

function renderCloze(part) {
  const section = makeElement("section", "exam-part");
  section.dataset.partType = part.type;
  section.id = part.id;
  section.append(
    makeElement("span", "exam-part-kicker", part.label || "Section A"),
    makeElement("h2", "exam-part-title", part.title || "Section A")
  );
  const column = makeElement("div", "exam-column");
  appendInstruction(column, part.instructions);
  const passage = makeElement("div", "exam-passage");
  for (const paragraph of part.paragraphs || []) {
    const p = makeElement("p");
    const pieces = paragraph.split(/(\{\{\d+\}\})/g);
    for (const piece of pieces) {
      const match = piece.match(/^\{\{(\d+)\}\}$/);
      if (match) p.append(makeElement("span", "cloze-blank", match[1]));
      else p.append(document.createTextNode(piece));
    }
    passage.append(p);
  }
  column.append(passage);
  if (part.wordBank?.length) {
    const bank = makeElement("div", "word-bank");
    for (const item of part.wordBank) {
      bank.append(makeElement("span", "word-bank-item", `${item.label}) ${item.word}`));
    }
    column.append(bank);
  }
  section.append(column);
  return section;
}

function renderMatching(part) {
  const section = makeElement("section", "exam-part");
  section.dataset.partType = part.type;
  section.id = part.id;
  section.append(
    makeElement("span", "exam-part-kicker", part.label || "Section B"),
    makeElement("h2", "exam-part-title", part.title || "Section B")
  );
  const column = makeElement("div", "exam-column");
  appendInstruction(column, part.instructions);
  const passage = makeElement("div", "exam-passage");
  for (const paragraph of part.paragraphs || []) {
    const p = makeElement("p");
    p.append(makeElement("span", "paragraph-label", `${paragraph.label})`));
    p.append(document.createTextNode(` ${paragraph.text}`));
    passage.append(p);
  }
  column.append(passage);
  if (part.statements?.length) {
    const statements = makeElement("div", "exam-statements");
    for (const statement of part.statements) {
      statements.append(
        makeElement("p", "", `${statement.number}. ${statement.text}`)
      );
    }
    column.append(statements);
  }
  section.append(column);
  return section;
}

function renderChoice(part) {
  const section = makeElement("section", "exam-part");
  section.dataset.partType = part.type;
  section.id = part.id;
  section.append(
    makeElement("span", "exam-part-kicker", part.label || "Section C"),
    makeElement("h2", "exam-part-title", part.title || "Section C")
  );
  const column = makeElement("div", "exam-column");
  appendInstruction(column, part.instructions);
  for (const passage of part.passages || []) {
    const block = makeElement("section", "exam-passage-block");
    if (passage.label) block.append(makeElement("span", "exam-note", passage.label));
    if (passage.title) block.append(makeElement("h3", "exam-passage-title", passage.title));
    appendParagraphs(block, passage.paragraphs);
    for (const question of passage.questions || []) appendQuestion(block, question);
    column.append(block);
  }
  section.append(column);
  return section;
}

function renderTranslation(part) {
  const section = makeElement("section", "exam-part");
  section.dataset.partType = part.type;
  section.id = part.id;
  section.append(
    makeElement("span", "exam-part-kicker", part.label || "Translation"),
    makeElement("h2", "exam-part-title", part.title || "Translation")
  );
  const column = makeElement("div", "exam-column");
  appendInstruction(column, part.instructions);
  appendParagraphs(column, part.prompt || [], "translation-prompt");
  section.append(column);
  return section;
}

function renderPart(part, context) {
  if (part.type === "writing") return renderWriting(part, context);
  if (part.type === "reading_cloze") return renderCloze(part);
  if (part.type === "reading_matching") return renderMatching(part);
  if (part.type === "reading_choice") return renderChoice(part);
  if (part.type === "translation") return renderTranslation(part);
  const section = makeElement("section", "exam-part");
  section.dataset.partType = part.type || "unknown";
  section.id = part.id;
  section.append(makeElement("h2", "exam-part-title", part.label || "Untitled part"));
  return section;
}

function setActivePart(partId, move = false) {
  for (const link of partNavNode.querySelectorAll("[data-part-target]")) {
    if (link.dataset.partTarget === partId) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  }
  document.body.dataset.activePart = partId;
  if (move) document.getElementById(partId)?.scrollIntoView({ block: "start" });
}

function renderPaper(paper, baseUrl) {
  paperTitleNode.textContent = displayTitle(paper);
  paperExamNode.textContent = `CET-6 · ${examLabel(paper)}`;
  paperQualityNode.textContent = qualityLabel(paper.quality);
  document.title = `${displayTitle(paper)} · 词篇`;
  const context = {
    assets: new Map((paper.assets || []).map((asset) => [asset.id, asset])),
    baseUrl,
  };

  partNavNode.replaceChildren(
    ...paper.parts.map((part) => {
      const button = makeElement("button", "part-link", part.navLabel || part.label);
      button.type = "button";
      button.dataset.partTarget = part.id;
      button.addEventListener("click", () => setActivePart(part.id, true));
      return button;
    })
  );
  partNavNode.hidden = false;
  partsNode.replaceChildren(...paper.parts.map((part) => renderPart(part, context)));
  showReaderTools();
  const firstReading = paper.parts.find((part) => part.type.startsWith("reading_"));
  setActivePart(firstReading?.id || paper.parts[0]?.id || "", false);
  if (firstReading) {
    requestAnimationFrame(() => {
      document.getElementById(firstReading.id)?.scrollIntoView({ block: "start" });
    });
  }
}

function errorStatus(error) {
  if (!(error instanceof ReadingPackError)) {
    return "试卷无法读取。请返回目录重试。";
  }
  if (error.code === "PACK_MISSING") {
    return "内容包未安装。请按使用说明安装私用内容包。";
  }
  if (error.code === "NETWORK_UNAVAILABLE") {
    return "网络连接不可用，试卷暂时无法载入。";
  }
  if (error.code === "MANIFEST_INVALID" || error.code === "PACK_UNREADABLE") {
    return "内容包清单无法读取。请返回目录后重试。";
  }
  if (error.code === "PAPER_MISSING") {
    return "试卷文件缺失。请检查内容包是否完整。";
  }
  if (error.code === "PAPER_INVALID") {
    return "试卷文件格式损坏。请重新导入这套试卷。";
  }
  return "试卷无法读取。请返回目录重试。";
}

async function init() {
  const paperId = paperIdFromHash();
  if (!paperId) {
    paperTitleNode.textContent = "未选择试卷";
    setStatus("没有指定要打开的试卷。返回目录后重新选择。", "error");
    return;
  }
  try {
    const index = await loadPackIndex();
    const loaded = await loadPaper(index, paperId);
    document.body.dataset.packMode = index.mode;
    setStatus("", "ready");
    renderPaper(loaded.paper, loaded.baseUrl);
  } catch (error) {
    paperTitleNode.textContent = "试卷无法打开";
    setStatus(errorStatus(error), "error");
    statusNode.dataset.code = error?.code || "UNKNOWN";
  }
}

fontSmallerNode.addEventListener("click", () => stepExamFont(-1));
fontLargerNode.addEventListener("click", () => stepExamFont(1));
fontResetNode.addEventListener("click", resetExamFont);

init();
