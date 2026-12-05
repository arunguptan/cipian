const APP_VERSION = "0.3.0";
const CONTENT_SOURCE_KEY = "cipian:content-source";
const PROGRESS_KEY = "cipian:progress";
const LAST_PACK_KEY = "cipian:last-pack";
const LAST_SYNC_KEY = "cipian:last-sync";
const MARK_STORAGE_PREFIX = "vocab-reader:";
const VIEW_NAMES = ["today", "vocab", "library", "notes", "settings"];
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
  vocabPage: null,
  installPrompt: null,
  toastTimer: null,
  marks: 0,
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
  } catch {
    /* storage may be unavailable in private mode */
  }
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

function countMarks() {
  let count = 0;
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (!key || !key.startsWith(MARK_STORAGE_PREFIX)) continue;
      const value = JSON.parse(localStorage.getItem(key) || "null");
      if (Array.isArray(value)) count += value.length;
      else if (Array.isArray(value?.marks)) count += value.marks.length;
      else if (value && typeof value === "object") count += Object.keys(value).length;
    }
  } catch {
    return 0;
  }
  return count;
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
  $("#connectionText").textContent = online ? "可同步" : "离线阅读";
  $("#offlineHint").textContent = online
    ? "在线时可同步新内容；已打开的内容包可离线阅读。"
    : "当前离线，已缓存内容仍可阅读。";
}

function routeFromHash() {
  const [viewName, pageName = ""] = location.hash
    .replace(/^#\/?/, "")
    .split("?")[0]
    .split("/");
  const view = VIEW_NAMES.includes(viewName) ? viewName : "today";
  const vocabPage =
    view === "vocab" && Object.hasOwn(VOCAB_REVIEWS, pageName) ? pageName : null;
  return { view, vocabPage };
}

function renderVocabReview(pageName) {
  const review = VOCAB_REVIEWS[pageName] || null;
  const hub = $("#vocabHub");
  const pane = $("#vocabReviewPane");
  if (!hub || !pane) return;

  hub.hidden = Boolean(review);
  pane.hidden = !review;
  document.body.classList.toggle("is-reviewing-vocab", Boolean(review));
  if (!review) return;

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

function setView(view, { syncHash = true, vocabPage = null } = {}) {
  const target = VIEW_NAMES.includes(view) ? view : "today";
  const activeVocabPage =
    target === "vocab" && Object.hasOwn(VOCAB_REVIEWS, vocabPage)
      ? vocabPage
      : null;
  state.currentView = target;
  state.vocabPage = activeVocabPage;
  $$(".view").forEach((node) => {
    node.hidden = node.dataset.view !== target;
  });
  $$(".nav-item").forEach((node) => {
    const active = node.dataset.viewTarget === target;
    node.classList.toggle("is-active", active);
    if (active) node.setAttribute("aria-current", "page");
    else node.removeAttribute("aria-current");
  });
  if (target === "vocab") renderVocabReview(activeVocabPage);
  if (target === "library") renderAllPacks();
  if (target === "notes") renderNotes();
  const nextHash =
    target === "vocab" && activeVocabPage
      ? `#vocab/${activeVocabPage}`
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

function renderNotes() {
  state.marks = countMarks();
  $("#markCount").textContent = `${state.marks} 条标记`;
  const pack = state.packs[0];
  $("#openMarksReader").href = pack ? resolveContentUrl(pack.readerUrl) : "./content/";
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
  renderNotes();
}

async function loadContent({ force = false } = {}) {
  const cacheKey = "cipian:manifest-cache";
  const cached = readJson(cacheKey, null);
  if (cached && !force) {
    state.manifest = cached;
    renderManifest();
  }

  const url = `${resolveContentUrl("manifest.json")}?t=${Date.now()}`;
  try {
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const manifest = await response.json();
    state.manifest = manifest;
    writeJson(cacheKey, manifest);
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

async function checkAppUpdate({ manual = false } = {}) {
  try {
    let response = await fetch(`./release.json?t=${Date.now()}`, { cache: "no-store" });
    if (!response.ok) {
      response = await fetch(`./version.json?t=${Date.now()}`, { cache: "no-store" });
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const remote = await response.json();
    const current = APP_VERSION;
    const updateAvailable = Boolean(remote.version && remote.version !== current);
    const registration = await navigator.serviceWorker?.getRegistration();
    if (registration) await registration.update();
    let hashStatus = "";
    if (manual && remote.files?.length) {
      try {
        for (const file of remote.files) {
          if (!/^[\w./-]+$/.test(file.path || "") || file.path.includes("..")) {
            throw new Error(`非法发布路径：${file.path}`);
          }
          const asset = await fetch(`./${file.path}?verify=${encodeURIComponent(remote.version)}`, {
            cache: "no-store",
          });
          if (!asset.ok) throw new Error(`资源不可用：${file.path}`);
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
    $("#versionHint").textContent = `当前 v${current} · ${remote.build || remote.generatedAt?.slice(0, 10) || "本地构建"}${hashStatus}`;
  } catch {
    if (manual) toast("暂时无法检查应用更新");
    $("#versionHint").textContent = `当前 v${APP_VERSION} · 离线可用`;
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
  $("#vocabBackButton").addEventListener("click", (event) => {
    event.preventDefault();
    setView("vocab");
  });
  window.addEventListener("hashchange", () => {
    const route = routeFromHash();
    setView(route.view, { syncHash: false, vocabPage: route.vocabPage });
  });
}

function initSettings() {
  const savedSource = localStorage.getItem(CONTENT_SOURCE_KEY) || "./content";
  state.contentSource = normalizeSource(savedSource);
  $("#contentSourceInput").value = savedSource === "./content" ? "" : savedSource;
  $("#contentSourceHint").textContent = `当前：${state.contentSource}`;
  $("#aboutVersion").textContent = `v${APP_VERSION}`;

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

  $("#clearLocalButton").addEventListener("click", () => {
    if (!confirm("清除本机阅读进度和标记？内容包不会被删除。")) return;
    Object.keys(localStorage)
      .filter((key) => key.startsWith("cipian:") || key.startsWith(MARK_STORAGE_PREFIX))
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
    await navigator.serviceWorker.register("./sw.js");
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      const ready = await navigator.serviceWorker.ready;
      if (ready.active) ready.active.postMessage({ type: "CLAIM" });
    }
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (hadController) toast("应用已更新，刷新后生效");
    });
  } catch {
    /* offline cache is optional for the first render */
  }
}

async function init() {
  const route = routeFromHash();
  setView(route.view, { syncHash: false, vocabPage: route.vocabPage });
  initNavigation();
  initSettings();
  initInstallPrompt();
  setConnectionUi();
  window.addEventListener("online", setConnectionUi);
  window.addEventListener("offline", setConnectionUi);
  await initServiceWorker();
  await checkAppUpdate();
  await loadContent();
  if (!state.packs.length) {
    toast("内容包为空，请先运行 tools/ingest-pack.mjs");
  }
}

init();
