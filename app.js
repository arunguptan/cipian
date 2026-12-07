import { createLearningSyncManager } from "./learning-sync-client.js";

const APP_VERSION = "0.8.2";
const CONTENT_SOURCE_KEY = "cipian:content-source";
const PROGRESS_KEY = "cipian:progress";
const LAST_PACK_KEY = "cipian:last-pack";
const LAST_SYNC_KEY = "cipian:last-sync";
const WORDBOOK_KEY = "cipian:wordbook-v1";
const VOCAB_CATALOG_CACHE_KEY = "cipian:vocab-catalog-v1";
const PERSONAL_SEED_KEY = "cipian:personal-seed-v1";
const PERSONAL_SEED_PATH = "./personal/seed-gaokao-855.json";
const WORD_DETAILS_PATH = "./personal/word-details.json";
const CONTENT_CACHE_KEY = "cipian:manifest-cache";
const STARTUP_TIMEOUT_MS = 6000;
const VIEW_NAMES = ["today", "vocab", "library", "settings"];
const VOCAB_SOURCE_IDS = ["zhongkao", "gaokao", "cet4", "cet6"];
const LEARNING_SYNC_LOCAL_KEYS = new Set([
  PROGRESS_KEY,
  LAST_PACK_KEY,
  WORDBOOK_KEY,
]);
const VOCAB_REVIEWS = {
  zhongkao: { title: "中考基础摸底", path: "./vocab/zhongkao/index.html" },
  gaokao: { title: "高考增量摸底", path: "./vocab/gaokao/index.html" },
  cet4: { title: "四级增量摸底", path: "./vocab/cet4/index.html" },
  cet6: { title: "六级增量摸底", path: "./vocab/cet6/index.html" },
};

const state = {
  manifest: null,
  packs: [],
  contentSource: "./content",
  currentView: "today",
  vocabSection: "review",
  vocabPage: null,
  vocabWordCategory: null,
  vocabWordKey: null,
  vocabFilter: "all",
  wordbookQuery: "",
  vocabCatalog: null,
  wordbook: null,
  wordDetails: null,
  wordDetailsPromise: null,
  installPrompt: null,
  toastTimer: null,
  learningSync: null,
  learningSyncReady: null,
  syncSetupOpen: false,
};

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    if (LEARNING_SYNC_LOCAL_KEYS.has(key)) {
      state.learningSync?.scheduleSync("local-write");
    }
  } catch {
    /* storage may be unavailable in private mode */
  }
}

function withTimeout(promise, milliseconds, fallback) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(fallback), milliseconds);
  });
  return Promise.race([
    Promise.resolve(promise).finally(() => clearTimeout(timer)),
    timeout,
  ]);
}

function showStartupFailure() {
  const heroTitle = $("#heroTitle");
  const heroSummary = $("#heroSummary");
  if (heroTitle && !state.packs.length) {
    heroTitle.textContent = "内容暂时没有载入。";
  }
  if (heroSummary) {
    heroSummary.textContent =
      "请检查网络后点右上角同步；已缓存的阅读内容仍可离线打开。";
  }
}

function scheduleStartupFallback() {
  return setTimeout(() => {
    if (!state.packs.length) showStartupFailure();
  }, STARTUP_TIMEOUT_MS + 1000);
}

function reportNonFatalError(error) {
  console.warn("[词篇] 次要功能暂不可用", error);
}

async function checkForWaitingWorker(registration) {
  if (registration.waiting) {
    registration.waiting.postMessage({ type: "SKIP_WAITING" });
  }
  registration.addEventListener("updatefound", () => {
    const worker = registration.installing;
    if (!worker) return;
    worker.addEventListener("statechange", () => {
      if (worker.state === "installed" && navigator.serviceWorker.controller) {
        worker.postMessage({ type: "SKIP_WAITING" });
      }
    });
  });
}

async function settleBackground(promises) {
  const results = await Promise.allSettled(promises);
  for (const result of results) {
    if (result.status === "rejected") reportNonFatalError(result.reason);
  }
}

function startInit() {
  init().catch((error) => {
    console.error(error);
    showStartupFailure();
    setConnectionUi();
    toast("启动失败，请刷新页面");
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", startInit, { once: true });
} else {
  startInit();
}

function normalizeSource(value) {
  const source = String(value || "").trim();
  if (!source) return "./content";
  if (/^https?:\/\//i.test(source)) return source.replace(/\/+$/, "");
  return source.replace(/\/+$/, "") || "./content";
}

function resolveContentUrl(path) {
  if (/^https?:\/\//i.test(path)) return path;
  if (/^https?:\/\//i.test(state.contentSource)) {
    return `${state.contentSource}/${String(path).replace(/^\.?\//, "")}`;
  }
  return new URL(path, new URL(state.contentSource + "/", location.href)).href;
}

function formatDate(value) {
  if (!value) return "今天";
  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("zh-CN", {
    month: "long",
    day: "numeric",
    weekday: "short",
  }).format(date);
}

function formatShortDate(value) {
  if (!value) return "—";
  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return value;
  return `${String(date.getMonth() + 1).padStart(2, "0")}.${String(date.getDate()).padStart(2, "0")}`;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[char]));
}

function emptyWordbook() {
  return { schema: 1, entries: {} };
}

function readWordbook() {
  const stored = readJson(WORDBOOK_KEY, emptyWordbook());
  if (!stored || typeof stored !== "object" || Array.isArray(stored.entries)) {
    return emptyWordbook();
  }
  if (!stored.entries || typeof stored.entries !== "object") {
    stored.entries = {};
  }
  stored.schema = 1;
  return stored;
}

function writeWordbook(wordbook) {
  state.wordbook = wordbook;
  writeJson(WORDBOOK_KEY, wordbook);
  updateWordbookCount();
}

function vocabCategory(categoryId) {
  return state.vocabCatalog?.categories?.find(
    (category) => category.id === categoryId
  ) || null;
}

function vocabCatalogWord(categoryId, wordKey) {
  return state.vocabCatalog?.words?.find(
    (word) => word.categoryId === categoryId && word.key === wordKey
  ) || null;
}

function wordbookEntry(categoryId, wordKey) {
  return state.wordbook?.entries?.[`${categoryId}:${wordKey}`] || null;
}

async function loadWordDetails() {
  if (state.wordDetails) return state.wordDetails;
  if (!state.wordDetailsPromise) {
    state.wordDetailsPromise = fetch(WORD_DETAILS_PATH, { cache: "no-cache" })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then((payload) => {
        if (
          payload?.schema !== 1 ||
          !payload.words ||
          typeof payload.words !== "object"
        ) {
          throw new Error("词条数据格式错误");
        }
        state.wordDetails = payload;
        return payload;
      })
      .catch(() => {
        state.wordDetailsPromise = null;
        return null;
      });
  }
  return state.wordDetailsPromise;
}

function wordDetailData(entry) {
  return state.wordDetails?.words?.[entry.key] ||
    state.wordDetails?.words?.[String(entry.word || "").toLowerCase()] ||
    null;
}

function renderCollocations(collocations) {
  const list = $("#wordDetailCollocations");
  if (!list) return;
  if (!Array.isArray(collocations) || !collocations.length) {
    list.innerHTML = '<li class="word-detail-empty">暂无可靠搭配，先结合释义和阅读语境记忆。</li>';
    return;
  }
  list.innerHTML = collocations.slice(0, 4).map((item) => {
    const phrase = escapeHtml(item?.phrase || "");
    const meaning = escapeHtml(item?.meaning || "");
    return `
      <li class="word-detail-collocation">
        <strong>${phrase}</strong>
        ${meaning ? `<span>${meaning}</span>` : ""}
      </li>
    `;
  }).join("");
}

function updateWordDetailData(entry, { failed = false } = {}) {
  const detail = wordDetailData(entry);
  const meaning = $("#wordDetailMeaning");
  const phonetic = $("#wordDetailPhonetic");
  const note = $("#wordDetailDataNote");
  if (meaning) {
    meaning.textContent = detail?.meaning ||
      (failed
        ? "词条数据暂不可用；阅读和标记功能不受影响。"
        : state.wordDetails
          ? "该词暂无可用的静态释义。"
          : "正在加载释义…");
  }
  if (phonetic) {
    phonetic.textContent = detail?.phonetic ? `/ ${detail.phonetic} /` : "";
  }
  renderCollocations(detail?.collocations || []);
  if (note) {
    note.textContent = detail
      ? "离线词条：ECDICT 释义 + 语料/词典搭配"
      : failed
        ? "词条数据加载失败，可继续使用单词本和阅读功能"
        : state.wordDetails
          ? "静态词条数据中没有这个单词"
          : "词条数据加载中";
  }
}

function hydrateWordDetail(entry) {
  updateWordDetailData(entry);
  loadWordDetails().then((payload) => {
    if (
      state.currentView === "vocab" &&
      state.vocabSection === "wordbook" &&
      state.vocabWordCategory === entry.categoryId &&
      state.vocabWordKey === entry.key
    ) {
      updateWordDetailData(entry, { failed: !payload });
    }
  });
}

function readReviewKeys(storageKey) {
  try {
    const parsed = JSON.parse(localStorage.getItem(storageKey) || "[]");
    return Array.isArray(parsed) ? parsed.filter((key) => typeof key === "string") : [];
  } catch {
    return [];
  }
}

async function applyPersonalSeed(catalog) {
  try {
    const response = await fetch(PERSONAL_SEED_PATH, { cache: "no-cache" });
    if (!response.ok) return 0;
    const seed = await response.json();
    if (
      seed?.schema !== 1 ||
      !seed.id ||
      !seed.categoryId ||
      !Array.isArray(seed.words) ||
      seed.words.length !== seed.wordCount
    ) {
      return 0;
    }
    if (localStorage.getItem(PERSONAL_SEED_KEY) === seed.id) return 0;
    const category = catalog.categories?.find(
      (item) => item.id === seed.categoryId
    );
    if (!category || category.datasetVersion !== seed.datasetVersion) return 0;

    const catalogWords = new Map(
      (catalog.words || [])
        .filter((word) => word.categoryId === seed.categoryId)
        .map((word) => [word.key, word])
    );
    const merged = new Set(readReviewKeys(category.storageKey));
    let matched = 0;
    for (const item of seed.words) {
      const key = typeof item?.key === "string" ? item.key : "";
      if (!catalogWords.has(key)) continue;
      matched += 1;
      merged.add(key);
    }
    if (matched !== seed.wordCount) return 0;

    localStorage.setItem(
      category.storageKey,
      JSON.stringify([...merged].sort((left, right) => left.localeCompare(right)))
    );
    localStorage.setItem(PERSONAL_SEED_KEY, seed.id);
    state.learningSync?.scheduleSync("personal-seed");
    return seed.wordCount;
  } catch {
    return 0;
  }
}

function updateWordbookCount() {
  const count = Object.keys(state.wordbook?.entries || {}).length;
  const badge = $("#wordbookTabCount");
  if (!badge) return;
  badge.textContent = String(count);
  badge.hidden = count === 0;
}

function syncWordbook({ announce = false } = {}) {
  if (!state.vocabCatalog?.categories?.length) return 0;

  const previous = readWordbook();
  const next = { schema: 1, entries: { ...(previous.entries || {}) } };
  const catalogWords = new Map(
    (state.vocabCatalog.words || []).map((word) => [
      `${word.categoryId}:${word.key}`,
      word,
    ])
  );
  const activeIds = new Set();
  const now = new Date().toISOString();
  let added = 0;

  for (const category of state.vocabCatalog.categories) {
    for (const wordKey of readReviewKeys(category.storageKey)) {
      const id = `${category.id}:${wordKey}`;
      const catalogWord = catalogWords.get(id);
      if (!catalogWord) continue;
      activeIds.add(id);
      const existing = next.entries[id];
      next.entries[id] = {
        id,
        word: catalogWord.word,
        key: catalogWord.key,
        categoryId: category.id,
        sourceNumbers: [...catalogWord.sourceNumbers],
        status: existing?.status || "待复习",
        addedAt: existing?.addedAt || now,
        addedAtSource: existing?.addedAtSource || "detected",
      };
      if (!existing) added += 1;
    }
  }

  let removed = 0;
  for (const id of Object.keys(next.entries)) {
    if (!activeIds.has(id)) {
      delete next.entries[id];
      removed += 1;
    }
  }

  writeWordbook(next);
  if (state.currentView === "vocab" && state.vocabSection === "wordbook") {
    renderVocabWorkspace(
      state.vocabSection,
      state.vocabPage,
      state.vocabWordCategory,
      state.vocabWordKey
    );
  }
  if (announce && (added || removed)) {
    const delta = added ? `新增 ${added} 词` : `移除 ${removed} 词`;
    toast(`单词本已同步：${delta}`);
  }
  return Object.keys(next.entries).length;
}

function wordbookCategories() {
  return state.vocabCatalog?.categories || [];
}

function formatWordbookDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "日期未知";
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const days = Math.round((start - target) / 86_400_000);
  if (days === 0) return "今天";
  if (days === 1) return "昨天";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "long",
    day: "numeric",
  }).format(date);
}

function formatWordbookDetailDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "未知";
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function filteredWordbookEntries() {
  const query = state.wordbookQuery.trim().toLowerCase();
  return Object.values(state.wordbook?.entries || {})
    .filter((entry) => state.vocabFilter === "all" || entry.categoryId === state.vocabFilter)
    .filter((entry) => {
      if (!query) return true;
      const category = vocabCategory(entry.categoryId);
      return [
        entry.word,
        category?.title,
        category?.label,
        ...(entry.sourceNumbers || []),
      ].join(" ").toLowerCase().includes(query);
    })
    .sort((left, right) => {
      const dateOrder = new Date(right.addedAt) - new Date(left.addedAt);
      if (dateOrder) return dateOrder;
      return left.word.localeCompare(right.word);
    });
}

function csvCell(value) {
  return `"${String(value ?? "").replaceAll('"', '""')}"`;
}

function downloadWordbook(format) {
  const entries = filteredWordbookEntries();
  if (!entries.length) {
    toast("当前没有可导出的单词");
    return;
  }

  const date = new Date().toISOString().slice(0, 10);
  let content;
  let mime;
  if (format === "csv") {
    const rows = [
      ["word", "category", "source_numbers", "status", "added_at"],
      ...entries.map((entry) => {
        const category = vocabCategory(entry.categoryId);
        return [
          entry.word,
          category?.label || category?.title || entry.categoryId,
          (entry.sourceNumbers || []).join("|"),
          entry.status || "待复习",
          entry.addedAt,
        ];
      }),
    ];
    content = `\uFEFF${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`;
    mime = "text/csv;charset=utf-8";
  } else {
    const seen = new Set();
    const words = [];
    for (const entry of entries) {
      const word = String(entry.word || "").trim();
      const key = word.toLocaleLowerCase();
      if (!word || seen.has(key)) continue;
      seen.add(key);
      words.push(word);
    }
    content = `${words.join(" ")}\n`;
    mime = "text/plain;charset=utf-8";
  }

  const blob = new Blob([content], { type: mime });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `cipian-wordbook-${date}.${format === "csv" ? "csv" : "txt"}`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  toast(`已导出 ${entries.length} 个单词`);
}

function getProgress() {
  return readJson(PROGRESS_KEY, {});
}

function getOpenedPacks() {
  return getProgress().opened || {};
}

function markPackOpened(pack) {
  const progress = getProgress();
  progress.opened = progress.opened || {};
  progress.opened[pack.id] = new Date().toISOString();
  writeJson(PROGRESS_KEY, progress);
  writeJson(LAST_PACK_KEY, pack.id);
  updateProgressUi();
}

function toast(message) {
  const node = $("#toast");
  node.textContent = message;
  node.classList.add("is-visible");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => node.classList.remove("is-visible"), 2800);
}

function setConnectionUi() {
  const online = navigator.onLine;
  $("#connectionPill").classList.toggle("is-offline", !online);
  $("#connectionText").textContent = online ? "内容可用" : "离线阅读";
  $("#offlineHint").textContent = online
    ? "在线时可同步新内容；已打开的内容包可离线阅读。"
    : "当前离线，已缓存内容仍可阅读。";
}

function routeFromHash() {
  const [viewName, sectionName = "", detailCategory = "", detailKey = ""] = location.hash
    .replace(/^#\/?/, "")
    .split("?")[0]
    .split("/");
  const view = VIEW_NAMES.includes(viewName) ? viewName : "today";
  const vocabSection =
    view === "vocab" && sectionName === "wordbook" ? "wordbook" : "review";
  const vocabPage =
    vocabSection === "review" && Object.hasOwn(VOCAB_REVIEWS, sectionName)
      ? sectionName
      : null;
  let wordCategory = null;
  let wordKey = null;
  if (
    vocabSection === "wordbook" &&
    VOCAB_SOURCE_IDS.includes(detailCategory) &&
    detailKey
  ) {
    wordCategory = detailCategory;
    try {
      wordKey = decodeURIComponent(detailKey);
    } catch {
      wordKey = detailKey;
    }
  }
  return { view, vocabSection, vocabPage, wordCategory, wordKey };
}

function renderWordbook() {
  const filters = $("#wordbookFilters");
  const list = $("#wordbookList");
  const total = $("#wordbookTotal");
  const search = $("#wordbookSearch");
  if (!filters || !list || !total || !search) return;

  const entries = Object.values(state.wordbook?.entries || {});
  const categories = wordbookCategories();
  const filterCounts = new Map(
    categories.map((category) => [
      category.id,
      entries.filter((entry) => entry.categoryId === category.id).length,
    ])
  );
  filters.innerHTML = [
    { id: "all", label: "全部", count: entries.length },
    ...categories.map((category) => ({
      id: category.id,
      label: category.level,
      count: filterCounts.get(category.id) || 0,
    })),
  ].map((filter) => `
    <button
      class="wordbook-filter${state.vocabFilter === filter.id ? " is-active" : ""}"
      type="button"
      data-wordbook-filter="${escapeHtml(filter.id)}"
      aria-pressed="${state.vocabFilter === filter.id}"
    >
      ${escapeHtml(filter.label)}
      <span>${filter.count}</span>
    </button>
  `).join("");

  if (document.activeElement !== search) search.value = state.wordbookQuery;
  const visible = filteredWordbookEntries();
  total.textContent = `${visible.length} 词`;
  updateWordbookCount();

  if (!visible.length) {
    list.innerHTML = `
      <div class="wordbook-empty">
        <strong>${entries.length ? "没有匹配的词。" : "还没有生词。"}</strong>
        <p>${entries.length ? "换个来源或关键词试试。" : "先去摸底，点出不熟或模糊的词。"}</p>
        <button class="secondary-button" data-vocab-jump="review" type="button">
          ${entries.length ? "查看全部单词" : "去摸底"}
        </button>
      </div>
    `;
    return;
  }

  const groups = new Map();
  for (const entry of visible) {
    const label = formatWordbookDate(entry.addedAt);
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(entry);
  }

  list.innerHTML = [...groups.entries()].map(([label, group]) => `
    <section class="wordbook-day">
      <div class="wordbook-day-head">
        <span>${escapeHtml(label)}</span>
        <small>${group.length} 词</small>
      </div>
      <div class="wordbook-rows">
        ${group.map((entry) => {
          const category = vocabCategory(entry.categoryId);
          return `
            <button
              class="wordbook-word"
              type="button"
              data-wordbook-open
              data-word-category="${escapeHtml(entry.categoryId)}"
              data-word-key="${escapeHtml(entry.key)}"
            >
              <span>
                <strong>${escapeHtml(entry.word)}</strong>
                <small>${escapeHtml(category?.label || "来源未知")}</small>
              </span>
              <b aria-hidden="true">›</b>
            </button>
          `;
        }).join("")}
      </div>
    </section>
  `).join("");
}

function renderWordDetail(entry) {
  const category = vocabCategory(entry.categoryId);
  if (!category) return;
  $("#wordDetailWord").textContent = entry.word;
  $("#wordDetailCategory").textContent = category.title;
  $("#wordDetailCategoryValue").textContent = category.title;
  $("#wordDetailLevel").textContent = category.level;
  $("#wordDetailNumbers").textContent =
    entry.sourceNumbers?.length ? entry.sourceNumbers.join(", ") : "—";
  $("#wordDetailAdded").textContent = formatWordbookDetailDate(entry.addedAt);
  $("#wordDetailStatus").textContent = entry.status || "待复习";
  $("#wordDetailSourceLink").href = `#vocab/${category.id}`;
  $("#removeWordButton").dataset.wordCategory = entry.categoryId;
  $("#removeWordButton").dataset.wordKey = entry.key;
  hydrateWordDetail(entry);
}

function renderVocabWorkspace(
  section,
  pageName,
  wordCategory = null,
  wordKey = null
) {
  const review = VOCAB_REVIEWS[pageName] || null;
  const reviewSection = $("#vocabReviewSection");
  const wordbookSection = $("#vocabWordbookSection");
  const wordbookHome = $("#wordbookHome");
  const wordbookDetail = $("#wordbookDetail");
  const pane = $("#vocabReviewPane");
  if (!reviewSection || !wordbookSection || !pane) return;

  const detailEntry =
    section === "wordbook" ? wordbookEntry(wordCategory, wordKey) : null;
  reviewSection.hidden = section === "wordbook" || Boolean(review);
  wordbookSection.hidden = section !== "wordbook";
  pane.hidden = !review;
  if (wordbookHome) wordbookHome.hidden = Boolean(detailEntry);
  if (wordbookDetail) wordbookDetail.hidden = !detailEntry;
  document.body.classList.toggle("is-reviewing-vocab", Boolean(review));
  document.body.classList.toggle("is-viewing-word", Boolean(detailEntry));
  $$("[role='tab'][data-vocab-section]").forEach((tab) => {
    const active = tab.dataset.vocabSection === section;
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
  });
  if (section === "wordbook") {
    if (detailEntry) renderWordDetail(detailEntry);
    else renderWordbook();
    return;
  }
  if (!review) {
    renderWordbook();
    return;
  }

  const frame = $("#vocabReviewFrame");
  $("#vocabReviewTitle").textContent = review.title;
  const reviewUrl = new URL(review.path, document.baseURI);
  reviewUrl.searchParams.set("embed", "1");
  if (frame.dataset.page !== pageName || frame.src !== reviewUrl.href) {
    frame.dataset.page = pageName;
    frame.src = reviewUrl.href;
  }
  frame.title = `${review.title} · 词篇内嵌版本`;
}

function setView(
  view,
  {
    syncHash = true,
    vocabSection = "review",
    vocabPage = null,
    wordCategory = null,
    wordKey = null,
  } = {}
) {
  const target = VIEW_NAMES.includes(view) ? view : "today";
  const activeVocabSection =
    target === "vocab" && vocabSection === "wordbook" ? "wordbook" : "review";
  const activeVocabPage =
    activeVocabSection === "review" &&
    Object.hasOwn(VOCAB_REVIEWS, vocabPage)
      ? vocabPage
      : null;
  const activeWordCategory =
    activeVocabSection === "wordbook" && VOCAB_SOURCE_IDS.includes(wordCategory)
      ? wordCategory
      : null;
  const activeWordKey =
    activeWordCategory && typeof wordKey === "string" && wordKey ? wordKey : null;
  state.currentView = target;
  state.vocabSection = activeVocabSection;
  state.vocabPage = activeVocabPage;
  state.vocabWordCategory = activeWordCategory;
  state.vocabWordKey = activeWordKey;
  $$(".view").forEach((node) => {
    node.hidden = node.dataset.view !== target;
  });
  $$(".nav-item").forEach((node) => {
    const active = node.dataset.viewTarget === target;
    node.classList.toggle("is-active", active);
    if (active) node.setAttribute("aria-current", "page");
    else node.removeAttribute("aria-current");
  });
  if (target === "vocab") {
    renderVocabWorkspace(
      activeVocabSection,
      activeVocabPage,
      activeWordCategory,
      activeWordKey
    );
  }
  if (target === "library") renderAllPacks();
  const nextHash =
    target === "vocab"
      ? activeVocabPage
        ? `#vocab/${activeVocabPage}`
        : activeVocabSection === "wordbook"
          ? activeWordCategory && activeWordKey
            ? `#vocab/wordbook/${activeWordCategory}/${encodeURIComponent(activeWordKey)}`
            : "#vocab/wordbook"
          : "#vocab"
      : `#${target}`;
  if (syncHash && location.hash !== nextHash) {
    history.replaceState(null, "", nextHash);
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function packSearchText(pack) {
  return [
    pack.title,
    pack.summary,
    pack.id,
    ...(pack.sampleWords || []),
  ].join(" ").toLowerCase();
}

function packCardTemplate(pack) {
  const opened = getOpenedPacks()[pack.id];
  return `
    <a class="pack-card" href="${escapeHtml(resolveContentUrl(pack.readerUrl))}" data-pack-id="${escapeHtml(pack.id)}">
      <div>
        <div class="pack-card-title">
          <strong>${escapeHtml(pack.title || pack.id)}</strong>
          ${opened ? '<span>已打开</span>' : '<span>新内容</span>'}
        </div>
        <p>${escapeHtml(pack.summary || "每日阅读内容包")}</p>
      </div>
      <div class="pack-card-meta">
        <span>${escapeHtml(formatShortDate(pack.date))}</span>
        <span>·</span>
        <span>${escapeHtml(pack.wordCount || "—")} 词</span>
        <span class="pack-open" aria-hidden="true">↗</span>
      </div>
    </a>
  `;
}

function renderPacks(container, packs) {
  if (!packs.length) {
    container.innerHTML = '<div class="empty-state">还没有内容包。运行导入脚本，把学习包放进 content/ 后刷新。</div>';
    return;
  }
  container.innerHTML = packs.map(packCardTemplate).join("");
  container.querySelectorAll("[data-pack-id]").forEach((link) => {
    link.addEventListener("click", () => {
      const pack = state.packs.find((item) => item.id === link.dataset.packId);
      if (pack) markPackOpened(pack);
    });
  });
}

function renderToday() {
  const pack = state.packs[0];
  if (!pack) {
    $("#heroTitle").textContent = "还没有今天的内容包。";
    $("#heroSummary").textContent = "把生成好的学习包导入 content/，词篇就会出现在这里。";
    $("#startReading").setAttribute("aria-disabled", "true");
    $("#resumeButton").disabled = true;
    return;
  }

  const opened = Boolean(getOpenedPacks()[pack.id]);
  $("#todayDate").textContent = formatDate(pack.date);
  $("#heroTitle").textContent = pack.title || "今天的内容";
  $("#heroSummary").textContent = pack.summary || "把今天的词放进一篇文章里，读到顺为止。";
  $("#metricWords").textContent = pack.wordCount || "—";
  $("#metricArticles").textContent = pack.articleCount || "—";
  $("#metricSentences").textContent = pack.longSentenceCount || "—";
  $("#tierNote").textContent = pack.tiers
    ? `A ${pack.tiers.A || 0} · B ${pack.tiers.B || 0} · C ${pack.tiers.C || 0}`
    : "A / B / C 分层";
  $("#startReading").href = resolveContentUrl(pack.readerUrl);
  $("#startReading").removeAttribute("aria-disabled");
  $("#startReading").querySelector("span").textContent = opened ? "继续阅读" : "开始阅读";
  $("#resumeButton").disabled = !opened;
  $("#progressCaption").textContent = opened ? "已打开过，继续把剩下的读完" : "读完第一段就算开始";
  $("#progressNumber").textContent = opened ? "1" : "0";
  $("#progressOrbit").style.setProperty("--progress", opened ? "12%" : "0%");
  $("#wordCloud").innerHTML = (pack.sampleWords || []).slice(0, 12).map((word) => `
    <span class="word-chip">${escapeHtml(word)}<small>${opened ? "已见" : "待读"}</small></span>
  `).join("") || '<span class="empty-state">词汇预览会在内容包导入后出现。</span>';

  $("#startReading").onclick = () => markPackOpened(pack);
  $("#resumeButton").onclick = () => {
    markPackOpened(pack);
    window.location.href = resolveContentUrl(pack.readerUrl);
  };
  renderPacks($("#recentPacks"), state.packs.slice(0, 4));
  $("#syncLabel").textContent = localStorage.getItem(LAST_SYNC_KEY)
    ? `上次同步 ${formatShortDate(localStorage.getItem(LAST_SYNC_KEY).slice(0, 10))}`
    : "本地内容";
}

function renderAllPacks() {
  const query = ($("#librarySearch")?.value || "").trim().toLowerCase();
  const packs = query
    ? state.packs.filter((pack) => packSearchText(pack).includes(query))
    : state.packs;
  $("#libraryCount").textContent = `${packs.length} 个包`;
  renderPacks($("#allPacks"), packs);
}

function updateProgressUi() {
  const opened = getOpenedPacks();
  const count = Object.keys(opened).length;
  const total = state.packs.length;
  const percentage = total ? Math.round((count / total) * 100) : 0;
  if ($("#progressOrbit")) $("#progressOrbit").style.setProperty("--progress", `${percentage}%`);
  if ($("#progressNumber")) $("#progressNumber").textContent = total ? String(percentage) : "0";
  if ($("#progressCaption")) {
    $("#progressCaption").textContent = total
      ? `已打开 ${count} / ${total} 个内容包`
      : "读完第一段就算开始";
  }
}

function renderManifest() {
  state.packs = Array.isArray(state.manifest?.packs) ? state.manifest.packs : [];
  renderToday();
  renderAllPacks();
}

async function loadContent({ force = false } = {}) {
  const cached = readJson(CONTENT_CACHE_KEY, null);
  if (cached && !force) {
    state.manifest = cached;
    renderManifest();
  }

  const url = `${resolveContentUrl("manifest.json")}?t=${Date.now()}`;
  try {
    const response = await withTimeout(
      fetch(url, { cache: "no-store" }),
      STARTUP_TIMEOUT_MS,
      null
    );
    if (!response) throw new Error("内容清单请求超时");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const manifest = await response.json();
    state.manifest = manifest;
    writeJson(CONTENT_CACHE_KEY, manifest);
    localStorage.setItem(LAST_SYNC_KEY, new Date().toISOString());
    renderManifest();
    setConnectionUi();
    if (force) toast(`已同步 ${state.packs.length} 个内容包`);
  } catch (error) {
    if (cached) {
      state.manifest = cached;
      renderManifest();
      setConnectionUi();
      if (force) toast("网络不可用，已显示上次同步的内容");
    } else {
      setConnectionUi();
      if (force) toast("暂时无法同步内容，请检查内容源");
    }
  }
}

async function loadVocabCatalog() {
  state.wordbook = readWordbook();
  const cached = readJson(VOCAB_CATALOG_CACHE_KEY, null);
  if (cached?.schema === 1 && Array.isArray(cached.categories) && Array.isArray(cached.words)) {
    state.vocabCatalog = cached;
    await applyPersonalSeed(cached);
    syncWordbook();
  }

  try {
    const response = await fetch("./vocab/catalog.json?t=" + Date.now(), {
      cache: "no-store",
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const catalog = await response.json();
    if (
      catalog.schema !== 1 ||
      !Array.isArray(catalog.categories) ||
      !Array.isArray(catalog.words) ||
      catalog.categories.length !== 4
    ) {
      throw new Error("词库目录格式错误");
    }
    state.vocabCatalog = catalog;
    writeJson(VOCAB_CATALOG_CACHE_KEY, catalog);
    await applyPersonalSeed(catalog);
    syncWordbook();
  } catch {
    if (!state.vocabCatalog) {
      updateWordbookCount();
      return;
    }
  }

  if (state.currentView === "vocab") {
    renderVocabWorkspace(
      state.vocabSection,
      state.vocabPage,
      state.vocabWordCategory,
      state.vocabWordKey
    );
  }
}

function removeWordFromWordbook(categoryId, wordKey) {
  const category = vocabCategory(categoryId);
  if (!category) return;
  const remaining = readReviewKeys(category.storageKey).filter(
    (key) => key !== wordKey
  );
  try {
    localStorage.setItem(category.storageKey, JSON.stringify(remaining));
    state.learningSync?.scheduleSync("wordbook-remove");
  } catch {
    toast("无法更新本机词表");
    return;
  }
  syncWordbook();
  const frame = $("#vocabReviewFrame");
  if (frame?.dataset.page === categoryId) {
    try {
      frame.contentWindow.location.reload();
    } catch {
      /* the hidden review frame may not be ready yet */
    }
  }
  setView("vocab", { vocabSection: "wordbook" });
  toast("已从单词本移除");
}

async function checkAppUpdate({ manual = false } = {}) {
  const versionHint = $("#versionHint");
  if (versionHint) {
    versionHint.textContent = `当前 v${APP_VERSION}`;
  }
  if (manual) toast("正在检查应用更新…");
  try {
    let response = await withTimeout(
      fetch(`./release.json?t=${Date.now()}`, { cache: "no-store" }),
      STARTUP_TIMEOUT_MS,
      null
    );
    if (!response?.ok) {
      response = await withTimeout(
        fetch(`./version.json?t=${Date.now()}`, { cache: "no-store" }),
        STARTUP_TIMEOUT_MS,
        null
      );
    }
    if (!response?.ok) throw new Error("版本清单不可用");
    const remote = await response.json();
    const current = APP_VERSION;
    const updateAvailable = Boolean(remote.version && remote.version !== current);
    const registration = await navigator.serviceWorker?.getRegistration();
    if (registration) {
      await withTimeout(registration.update(), STARTUP_TIMEOUT_MS, null);
    }
    let hashStatus = "";
    if (manual && remote.files?.length) {
      try {
        for (const file of remote.files) {
          if (!/^[\w./-]+$/.test(file.path || "") || file.path.includes("..")) {
            throw new Error(`非法发布路径：${file.path}`);
          }
          const asset = await withTimeout(
            fetch(`./${file.path}?verify=${encodeURIComponent(remote.version)}`, {
              cache: "no-store",
            }),
            STARTUP_TIMEOUT_MS * 2,
            null
          );
          if (!asset?.ok) throw new Error(`资源不可用：${file.path}`);
          const bytes = await asset.arrayBuffer();
          const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)))
            .map((byte) => byte.toString(16).padStart(2, "0"))
            .join("");
          if (digest !== file.sha256) throw new Error(`SHA-256 不匹配：${file.path}`);
        }
        hashStatus = ` · ${remote.files.length} 项哈希通过`;
      } catch (error) {
        hashStatus = " · 更新校验失败";
      }
    }
    if (manual) {
      toast(updateAvailable
        ? `发现新版本 v${remote.version}，刷新后生效`
        : `已经是最新版本${hashStatus}`);
    } else if (updateAvailable) {
      toast(`发现新版本 v${remote.version}，刷新后生效`);
    }
    if (versionHint) {
      versionHint.textContent = `当前 v${current} · ${remote.build || remote.generatedAt?.slice(0, 10) || "本地构建"}${hashStatus}`;
    }
  } catch {
    if (manual) toast("暂时无法检查应用更新");
    if (versionHint) versionHint.textContent = `当前 v${APP_VERSION} · 离线可用`;
  }
}

function initNavigation() {
  $$("[data-view-target]").forEach((button) => {
    button.addEventListener("click", () => setView(button.dataset.viewTarget));
  });
  $$("[data-vocab-target]").forEach((link) => {
    link.addEventListener("click", (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      event.preventDefault();
      setView("vocab", { vocabPage: link.dataset.vocabTarget });
    });
  });
  $$("[data-vocab-section]").forEach((tab) => {
    tab.addEventListener("click", () => {
      if (tab.dataset.vocabSection === "wordbook") syncWordbook();
      setView("vocab", { vocabSection: tab.dataset.vocabSection });
    });
  });
  $("#wordbookFilters")?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-wordbook-filter]");
    if (!button) return;
    state.vocabFilter = button.dataset.wordbookFilter;
    renderWordbook();
  });
  $("#wordbookSearch")?.addEventListener("input", (event) => {
    state.wordbookQuery = event.target.value;
    renderWordbook();
  });
  $("#exportWordbookCsv")?.addEventListener("click", () => {
    downloadWordbook("csv");
  });
  $("#exportWordbookTxt")?.addEventListener("click", () => {
    downloadWordbook("txt");
  });
  $("#wordbookList")?.addEventListener("click", (event) => {
    const jump = event.target.closest("[data-vocab-jump]");
    if (jump?.dataset.vocabJump === "review") {
      setView("vocab", { vocabSection: "review" });
      return;
    }
    const word = event.target.closest("[data-wordbook-open]");
    if (!word) return;
    setView("vocab", {
      vocabSection: "wordbook",
      wordCategory: word.dataset.wordCategory,
      wordKey: word.dataset.wordKey,
    });
  });
  $("#backToWordbook")?.addEventListener("click", (event) => {
    event.preventDefault();
    setView("vocab", { vocabSection: "wordbook" });
  });
  $("#removeWordButton")?.addEventListener("click", (event) => {
    const button = event.currentTarget;
    removeWordFromWordbook(
      button.dataset.wordCategory,
      button.dataset.wordKey
    );
  });
  $("#vocabBackButton").addEventListener("click", (event) => {
    event.preventDefault();
    syncWordbook();
    setView("vocab");
  });
  $("#vocabReviewFrame").addEventListener("load", () => syncWordbook());
  window.addEventListener("storage", (event) => {
    if (!state.vocabCatalog || !event.key) return;
    if (state.vocabCatalog.categories.some((category) => category.storageKey === event.key)) {
      syncWordbook();
    }
  });
  window.addEventListener("pageshow", () => syncWordbook());
  window.addEventListener("hashchange", () => {
    const route = routeFromHash();
    setView(route.view, {
      syncHash: false,
      vocabSection: route.vocabSection,
      vocabPage: route.vocabPage,
      wordCategory: route.wordCategory,
      wordKey: route.wordKey,
    });
  });
}

function syncStatusTone(status) {
  if (status.state === "synced") return "is-synced";
  if (status.state === "error") return "is-error";
  if (["syncing", "pending", "offline"].includes(status.state)) return "is-syncing";
  return "";
}

function renderLearningSyncMetrics(status) {
  const target = $("#syncMetrics");
  if (!target) return;
  const summary = status.summary;
  if (!summary) {
    target.textContent = "";
    return;
  }
  const values = [
    ["摸底", summary.reviews],
    ["单词本", summary.wordbook],
    ["文章标记", summary.marks],
    ["已读文章", summary.readArticles],
  ];
  target.replaceChildren(
    ...values.map(([label, count]) => {
      const item = document.createElement("span");
      item.textContent = `${label} ${count}`;
      return item;
    })
  );
}

function renderLearningSyncStatus(nextStatus = null) {
  const status = nextStatus || state.learningSync?.getStatus();
  if (!status) return;
  const config = status.config;
  const showPanel = Boolean(config);
  const showForm = !config || status.needsCredentials || state.syncSetupOpen;
  const panel = $("#syncConnectedPanel");
  const form = $("#syncSetupForm");
  if (!panel || !form) return;

  panel.hidden = !showPanel;
  form.hidden = !showForm;
  $("#cancelSyncSetupButton").hidden = !config;
  $("#syncStatusTitle").textContent = status.message || "同步状态未知";
  const timeText = status.lastSyncedAt
    ? `上次同步 ${new Intl.DateTimeFormat("zh-CN", {
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(status.lastSyncedAt))}`
    : status.pending
      ? "有变化等待上传"
      : "尚未完成首次同步";
  $("#syncStatusDetail").textContent = config
    ? `${timeText} · ${config.repo}`
    : timeText;
  $("#syncStatusDot").className = `sync-status-dot ${syncStatusTone(status)}`.trim();
  renderLearningSyncMetrics(status);
  $("#syncNowButton").disabled = Boolean(status.syncing);
  $("#connectSyncButton").disabled = Boolean(status.syncing);
  $("#showSyncSetupButton").disabled = Boolean(status.syncing);
  $("#disconnectSyncButton").disabled = Boolean(status.syncing);

  const feedback = $("#syncFeedback");
  if (feedback && showForm) {
    const message = status.needsCredentials
      ? "这台设备还没有可用的令牌或口令，请输入后连接。"
      : status.state === "error"
        ? status.message
        : "";
    feedback.textContent = message;
    feedback.classList.toggle("is-error", status.state === "error");
    feedback.classList.remove("is-success");
  }
}

function showSyncFeedback(message, tone = "") {
  const feedback = $("#syncFeedback");
  if (!feedback) return;
  feedback.textContent = message;
  feedback.classList.toggle("is-error", tone === "error");
  feedback.classList.toggle("is-success", tone === "success");
}

function handleLearningStateApplied() {
  state.wordbook = readWordbook();
  syncWordbook();
  updateWordbookCount();
  updateProgressUi();
  if (state.currentView === "vocab" && state.vocabSection === "wordbook") {
    renderVocabWorkspace(
      state.vocabSection,
      state.vocabPage,
      state.vocabWordCategory,
      state.vocabWordKey
    );
  }
}

function initLearningSync() {
  const manager = createLearningSyncManager({
    eventTarget: window,
    onStatus: renderLearningSyncStatus,
  });
  state.learningSync = manager;
  window.cipianLearningSync = manager;
  renderLearningSyncStatus(manager.getStatus());

  $("#connectSyncButton").addEventListener("click", async () => {
    const token = $("#syncTokenInput").value.trim();
    const passphrase = $("#syncPassphraseInput").value;
    if (!token || !passphrase) {
      showSyncFeedback("请输入 GitHub 令牌和同步口令。", "error");
      return;
    }
    showSyncFeedback("正在验证权限并合并学习记录…");
    try {
      await manager.configure({
        token,
        passphrase,
        remember: $("#rememberSyncInput").checked,
      });
      $("#syncTokenInput").value = "";
      $("#syncPassphraseInput").value = "";
      state.syncSetupOpen = false;
      renderLearningSyncStatus(manager.getStatus());
      showSyncFeedback("连接成功，已建立加密同步。", "success");
      toast("跨设备同步已开启");
    } catch (error) {
      showSyncFeedback(error?.message || "连接失败，请检查配置。", "error");
    }
  });

  $("#syncNowButton").addEventListener("click", async () => {
    showSyncFeedback("正在同步…");
    try {
      const status = await manager.syncNow({ force: true, reason: "manual" });
      if (status.state === "synced") toast("学习记录已同步");
      else if (status.state === "offline") toast("网络不可用，已保存在本机");
      else if (status.state === "error") toast(status.message);
    } catch (error) {
      showSyncFeedback(error?.message || "同步失败", "error");
    }
  });

  $("#showSyncSetupButton").addEventListener("click", () => {
    state.syncSetupOpen = true;
    renderLearningSyncStatus(manager.getStatus());
    $("#syncTokenInput").focus();
  });

  $("#cancelSyncSetupButton").addEventListener("click", () => {
    state.syncSetupOpen = false;
    $("#syncTokenInput").value = "";
    $("#syncPassphraseInput").value = "";
    renderLearningSyncStatus(manager.getStatus());
  });

  $("#disconnectSyncButton").addEventListener("click", async () => {
    if (!confirm("忘记这台设备上的同步令牌和口令？远端加密快照不会删除。")) return;
    try {
      await manager.disconnect();
      state.syncSetupOpen = false;
      renderLearningSyncStatus(manager.getStatus());
      showSyncFeedback("已从此设备移除同步凭据。");
      toast("已停止跨设备同步");
    } catch (error) {
      showSyncFeedback(error?.message || "无法移除同步设置", "error");
    }
  });

  window.addEventListener("cipian-learning-state-applied", handleLearningStateApplied);
  state.learningSyncReady = manager.init().catch((error) => {
    reportNonFatalError(error);
    showSyncFeedback(error?.message || "同步初始化失败，阅读功能不受影响。", "error");
    return manager.getStatus();
  });
  return state.learningSyncReady;
}

function initSettings() {
  const savedSource = localStorage.getItem(CONTENT_SOURCE_KEY) || "./content";
  state.contentSource = normalizeSource(savedSource);
  $("#contentSourceInput").value = savedSource === "./content" ? "" : savedSource;
  $("#contentSourceHint").textContent = `当前：${state.contentSource}`;
  $("#aboutVersion").textContent = `v${APP_VERSION}`;
  $("#versionHint").textContent = `当前 v${APP_VERSION}`;

  $("#saveSourceButton").addEventListener("click", () => {
    const value = normalizeSource($("#contentSourceInput").value || "./content");
    state.contentSource = value;
    localStorage.setItem(CONTENT_SOURCE_KEY, value);
    $("#contentSourceHint").textContent = `当前：${value}`;
    loadContent({ force: true });
    toast("内容源已保存");
  });

  $("#checkUpdateButton").addEventListener("click", () => checkAppUpdate({ manual: true }));
  $("#syncButton").addEventListener("click", () => loadContent({ force: true }));
  $("#librarySearch").addEventListener("input", renderAllPacks);
  initLearningSync();

  $("#installButton").addEventListener("click", async () => {
    if (!state.installPrompt) {
      toast("请使用浏览器菜单“添加到主屏幕”");
      return;
    }
    state.installPrompt.prompt();
    const result = await state.installPrompt.userChoice;
    if (result.outcome === "accepted") toast("词篇已添加到桌面");
    state.installPrompt = null;
  });

  $("#clearLocalButton").addEventListener("click", async () => {
    if (!confirm("清除本机阅读进度、阅读标记、单词本和同步凭据？远端加密快照不会被删除。")) return;
    try {
      await state.learningSync?.disconnect();
    } catch {
      /* local clearing must still work if IndexedDB is unavailable */
    }
    const reviewKeys = new Set(
      (state.vocabCatalog?.categories || []).map((category) => category.storageKey)
    );
    Object.keys(localStorage)
      .filter((key) => key.startsWith("cipian:") || reviewKeys.has(key))
      .forEach((key) => localStorage.removeItem(key));
    toast("本机记录已清除");
    setTimeout(() => location.reload(), 500);
  });
}

function initInstallPrompt() {
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    state.installPrompt = event;
  });
  window.addEventListener("appinstalled", () => {
    state.installPrompt = null;
    toast("词篇已安装");
  });
}

async function initServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  const hadController = Boolean(navigator.serviceWorker.controller);
  try {
    const registration = await withTimeout(
      navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" }),
      STARTUP_TIMEOUT_MS,
      null
    );
    if (!registration) return;
    await checkForWaitingWorker(registration);
    const ready = await withTimeout(navigator.serviceWorker.ready, STARTUP_TIMEOUT_MS, null);
    if (!ready) return;
    if (!navigator.serviceWorker.controller) {
      if (ready.active) ready.active.postMessage({ type: "CLAIM" });
    }
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      const reloadKey = "cipian:controller-reloaded-at";
      const lastReload = Number(sessionStorage.getItem(reloadKey) || 0);
      if (hadController && Date.now() - lastReload > 10_000) {
        sessionStorage.setItem(reloadKey, String(Date.now()));
        location.reload();
      }
    });
  } catch {
    /* offline cache is optional for the first render */
  }
}

async function init() {
  const startupFallback = scheduleStartupFallback();
  const route = routeFromHash();
  setView(route.view, {
    syncHash: false,
    vocabSection: route.vocabSection,
    vocabPage: route.vocabPage,
    wordCategory: route.wordCategory,
    wordKey: route.wordKey,
  });
  initNavigation();
  initSettings();
  initInstallPrompt();
  setConnectionUi();
  window.addEventListener("online", setConnectionUi);
  window.addEventListener("offline", setConnectionUi);
  const contentReady = loadContent();
  const vocabReady = loadVocabCatalog();
  const secondaryReady = Promise.all([
    initServiceWorker(),
    checkAppUpdate(),
    state.learningSyncReady,
  ]);
  await Promise.allSettled([
    withTimeout(contentReady, STARTUP_TIMEOUT_MS, null),
    withTimeout(vocabReady, STARTUP_TIMEOUT_MS * 2, null),
  ]);
  clearTimeout(startupFallback);
  if (!state.packs.length) {
    showStartupFailure();
    toast("内容暂时没有载入，请点右上角同步");
  }
  await withTimeout(settleBackground([secondaryReady]), STARTUP_TIMEOUT_MS, null);
}
