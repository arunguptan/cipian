import {
  DEFAULT_KDF_ITERATIONS,
  GitHubContentsStore,
  SyncError,
  applyLogicalState,
  buildLocalChanges,
  decryptSnapshot,
  deepEqual,
  emptySnapshot,
  encryptSnapshot,
  generateDeviceId,
  generateSaltBase64,
  mergeSnapshots,
  readLogicalState,
  summarizeSnapshot,
} from "./learning-sync-core.js";

export const DEFAULT_SYNC_REPO = "arunguptan/cipian-sync";
export const DEFAULT_SYNC_BRANCH = "main";
export const DEFAULT_SYNC_FILE = ".cipian/learning-state-v1.json";
export const SYNC_CONFIG_VERSION = 1;

const CONFIG_KEY = "config";
const BASELINE_KEY = "baseline";
const CACHE_KEY = "cache";
const LAST_SYNC_KEY = "lastSync";
const REVIEW_KEYS_KEY = "reviewKeys";
const SESSION_SECRET_KEY = "cipian:sync-session-v1";
const APPLIED_EVENT = "cipian-learning-state-applied";
const CHANGED_EVENT = "cipian-learning-state-changed";
const STATUS_EVENT = "cipian-sync-status";

function parseJson(value, fallback) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function timestampMs(value) {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isValidToken(token) {
  const value = String(token || "").trim();
  return value.length >= 20 && /^[A-Za-z0-9_-]+$/.test(value);
}

function normalizeConfig(input, fallback = {}) {
  const repo = String(input?.repo || fallback.repo || DEFAULT_SYNC_REPO).trim();
  const branch = String(input?.branch || fallback.branch || DEFAULT_SYNC_BRANCH).trim();
  const filePath = String(input?.filePath || fallback.filePath || DEFAULT_SYNC_FILE).trim();
  return {
    version: SYNC_CONFIG_VERSION,
    repo,
    branch,
    filePath,
    token: String(input?.token || fallback.token || ""),
    passphrase: String(input?.passphrase || fallback.passphrase || ""),
    salt: String(input?.salt || fallback.salt || ""),
    deviceId: String(input?.deviceId || fallback.deviceId || ""),
    remember: input?.remember ?? fallback.remember ?? true,
    configuredAt: input?.configuredAt || fallback.configuredAt || null,
    kdfIterations:
      Number(input?.kdfIterations || fallback.kdfIterations) ||
      DEFAULT_KDF_ITERATIONS,
  };
}

function publicConfig(config) {
  if (!config) return null;
  return {
    repo: config.repo,
    branch: config.branch,
    filePath: config.filePath,
    remember: Boolean(config.remember),
    configuredAt: config.configuredAt,
  };
}

function configIsComplete(config) {
  return Boolean(config?.token && config?.passphrase && config?.repo && config?.filePath);
}

function errorStatus(error) {
  if (error?.name === "AbortError") {
    return {
      state: "offline",
      message: "网络超时，学习记录已保存在本机",
    };
  }
  if (error?.retryable) {
    return {
      state: "offline",
      message: error.message || "网络不可用，学习记录已保存在本机",
    };
  }
  return {
    state: "error",
    message: error?.message || "同步失败",
  };
}

function mergeFirstRemoteState(remoteInput, localInput) {
  const remote = mergeSnapshots(remoteInput);
  const local = mergeSnapshots(localInput);
  const records = {};
  let latest = Math.max(
    timestampMs(remote.updatedAt),
    timestampMs(local.updatedAt)
  );

  for (const [key, record] of Object.entries(local.records)) {
    if (Object.prototype.hasOwnProperty.call(remote.records, key)) continue;
    records[key] = record;
    latest = Math.max(latest, timestampMs(record.updatedAt));
  }
  for (const [key, record] of Object.entries(remote.records)) {
    records[key] = record;
    latest = Math.max(latest, timestampMs(record.updatedAt));
  }

  return {
    ...emptySnapshot(),
    updatedAt: latest ? new Date(latest).toISOString() : null,
    records,
  };
}

export class IndexedDbMetaStore {
  constructor({
    databaseName = "cipian-learning-sync",
    storeName = "meta",
    indexedDb = globalThis.indexedDB,
  } = {}) {
    this.databaseName = databaseName;
    this.storeName = storeName;
    this.indexedDb = indexedDb;
    this.databasePromise = null;
  }

  async database() {
    if (!this.indexedDb) {
      throw new SyncError("当前浏览器不支持 IndexedDB，无法保存同步设置", {
        code: "idb_unavailable",
      });
    }
    if (!this.databasePromise) {
      this.databasePromise = new Promise((resolve, reject) => {
        const request = this.indexedDb.open(this.databaseName, 1);
        request.onupgradeneeded = () => {
          const database = request.result;
          if (!database.objectStoreNames.contains(this.storeName)) {
            database.createObjectStore(this.storeName);
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    }
    return this.databasePromise;
  }

  async get(key) {
    const database = await this.database();
    return new Promise((resolve, reject) => {
      const request = database
        .transaction(this.storeName, "readonly")
        .objectStore(this.storeName)
        .get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async set(key, value) {
    const database = await this.database();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(this.storeName, "readwrite");
      transaction.objectStore(this.storeName).put(value, key);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  }

  async delete(key) {
    const database = await this.database();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(this.storeName, "readwrite");
      transaction.objectStore(this.storeName).delete(key);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  }

  async clear() {
    const database = await this.database();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(this.storeName, "readwrite");
      transaction.objectStore(this.storeName).clear();
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  }
}

export class LearningSyncEngine {
  constructor({
    storage = globalThis.localStorage,
    metaStore = new IndexedDbMetaStore(),
    sessionStore = globalThis.sessionStorage,
    fetchImpl = globalThis.fetch?.bind(globalThis),
    storeFactory,
    reviewKeysProvider,
    eventTarget = globalThis.window,
    now = () => new Date(),
    onlineProvider = () => globalThis.navigator?.onLine !== false,
    debounceMs = 12_000,
    maxWaitMs = 60_000,
    autoPullMs = 5 * 60_000,
    siteRoot = new URL(".", import.meta.url),
    onStatus = null,
    defaultRepo = DEFAULT_SYNC_REPO,
    defaultBranch = DEFAULT_SYNC_BRANCH,
    defaultFilePath = DEFAULT_SYNC_FILE,
    kdfIterations = DEFAULT_KDF_ITERATIONS,
  } = {}) {
    if (!storage) throw new SyncError("浏览器存储不可用", { code: "storage_unavailable" });
    if (!metaStore) throw new SyncError("同步元数据存储不可用", { code: "idb_unavailable" });
    this.storage = storage;
    this.metaStore = metaStore;
    this.sessionStore = sessionStore;
    this.fetchImpl = fetchImpl;
    this.storeFactory = storeFactory || ((config) => new GitHubContentsStore({
      repo: config.repo,
      branch: config.branch,
      filePath: config.filePath,
      token: config.token,
      fetchImpl,
    }));
    this.reviewKeysProvider = reviewKeysProvider || (() => this.fetchReviewKeys());
    this.eventTarget = eventTarget;
    this.now = now;
    this.onlineProvider = onlineProvider;
    this.debounceMs = debounceMs;
    this.maxWaitMs = maxWaitMs;
    this.autoPullMs = autoPullMs;
    this.siteRoot = siteRoot;
    this.onStatus = onStatus;
    this.defaultRepo = defaultRepo;
    this.defaultBranch = defaultBranch;
    this.defaultFilePath = defaultFilePath;
    this.kdfIterations = kdfIterations;
    this.config = null;
    this.reviewKeys = [];
    this.reviewKeySet = new Set();
    this.initialized = false;
    this.syncing = false;
    this.applyingState = false;
    this.pendingRequested = false;
    this.debounceTimer = null;
    this.maxTimer = null;
    this.retryTimer = null;
    this.autoPullTimer = null;
    this.retryAttempt = 0;
    this.lastPullAt = 0;
    this.lastAppliedKeys = [];
    this.listenersInstalled = false;
    this.currentPromise = null;
    this.status = {
      state: "unconfigured",
      message: "尚未开启跨设备同步",
      detail: "",
      configured: false,
      needsCredentials: false,
      pending: false,
      lastSyncedAt: null,
      summary: null,
    };
  }

  setStatus(next = {}) {
    this.status = { ...this.status, ...next };
    try {
      this.onStatus?.(this.getStatus());
      this.eventTarget?.dispatchEvent?.(
        typeof CustomEvent === "function"
          ? new CustomEvent(STATUS_EVENT, { detail: this.getStatus() })
          : new Event(STATUS_EVENT)
      );
    } catch {
      /* UI notification is non-fatal */
    }
    return this.getStatus();
  }

  getStatus() {
    return {
      ...this.status,
      config: publicConfig(this.config),
      syncing: this.syncing,
    };
  }

  async sessionSecrets() {
    return parseJson(this.sessionStore?.getItem(SESSION_SECRET_KEY) || "null", null);
  }

  async saveSessionSecrets(token, passphrase) {
    try {
      this.sessionStore?.setItem(
        SESSION_SECRET_KEY,
        JSON.stringify({ token, passphrase })
      );
    } catch {
      /* session storage may be unavailable */
    }
  }

  async clearSessionSecrets() {
    try {
      this.sessionStore?.removeItem(SESSION_SECRET_KEY);
    } catch {
      /* ignore */
    }
  }

  async loadConfiguration() {
    const stored = await this.metaStore.get(CONFIG_KEY);
    const secrets = await this.sessionSecrets();
    this.config = stored
      ? normalizeConfig(stored, secrets || {})
      : null;
    if (!this.config) {
      this.setStatus({
        state: "unconfigured",
        message: "尚未开启跨设备同步",
        configured: false,
        needsCredentials: false,
        pending: false,
      });
      return null;
    }
    let changed = false;
    if (!this.config.deviceId) {
      this.config.deviceId = generateDeviceId();
      changed = true;
    }
    if (!this.config.salt) {
      this.config.salt = generateSaltBase64();
      changed = true;
    }
    if (!this.config.token || !this.config.passphrase) {
      this.setStatus({
        state: "needs_credentials",
        message: "这台设备还需要输入 GitHub 令牌和同步口令",
        configured: true,
        needsCredentials: true,
        pending: false,
      });
    } else {
      this.setStatus({
        state: "ready",
        message: "同步已配置",
        configured: true,
        needsCredentials: false,
      });
    }
    if (changed) await this.persistConfiguration();
    return this.config;
  }

  async persistConfiguration() {
    if (!this.config) return;
    const stored = {
      version: SYNC_CONFIG_VERSION,
      repo: this.config.repo,
      branch: this.config.branch,
      filePath: this.config.filePath,
      token: this.config.remember ? this.config.token : "",
      passphrase: this.config.remember ? this.config.passphrase : "",
      salt: this.config.salt,
      deviceId: this.config.deviceId,
      remember: Boolean(this.config.remember),
      configuredAt: this.config.configuredAt,
      kdfIterations: this.config.kdfIterations,
    };
    await this.metaStore.set(CONFIG_KEY, stored);
  }

  async fetchReviewKeys() {
    const url = new URL("vocab/catalog.json", this.siteRoot);
    const response = await this.fetchImpl(url.href, { cache: "no-cache" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const catalog = await response.json();
    const keys = (catalog.categories || [])
      .map((category) => category.storageKey)
      .filter((key) => typeof key === "string" && key);
    if (!keys.length) throw new Error("词汇目录缺少 storageKey");
    await this.metaStore.set(REVIEW_KEYS_KEY, keys);
    return keys;
  }

  async ensureReviewKeys() {
    if (this.reviewKeys.length) return this.reviewKeys;
    const cached = await this.metaStore.get(REVIEW_KEYS_KEY);
    if (Array.isArray(cached) && cached.length) {
      this.reviewKeys = cached.filter((key) => typeof key === "string");
    } else {
      try {
        this.reviewKeys = await this.reviewKeysProvider();
      } catch {
        if (!this.reviewKeys.length) {
          throw new SyncError("无法读取词汇分类，暂不能同步摸底标记", {
            code: "catalog_unavailable",
            retryable: true,
          });
        }
      }
    }
    this.reviewKeySet = new Set(this.reviewKeys);
    return this.reviewKeys;
  }

  async configure({
    token,
    passphrase,
    remember = true,
    repo = this.defaultRepo,
    branch = this.defaultBranch,
    filePath = this.defaultFilePath,
  } = {}) {
    const cleanToken = String(token || "").trim();
    const cleanPassphrase = String(passphrase || "");
    if (!isValidToken(cleanToken)) {
      throw new SyncError("GitHub 令牌格式不正确", { code: "invalid_pat" });
    }
    if (cleanPassphrase.length < 8) {
      throw new SyncError("同步口令至少需要 8 个字符", { code: "invalid_passphrase" });
    }
    const previous = this.config
      ? normalizeConfig(this.config)
      : normalizeConfig({
        repo,
        branch,
        filePath,
        remember,
        kdfIterations: this.kdfIterations,
      });
    const next = normalizeConfig({
      ...previous,
      repo,
      branch,
      filePath,
      token: cleanToken,
      passphrase: cleanPassphrase,
      remember: Boolean(remember),
      salt: previous.salt || generateSaltBase64(),
      deviceId: previous.deviceId || generateDeviceId(),
      configuredAt: new Date().toISOString(),
      kdfIterations: previous.kdfIterations || this.kdfIterations,
    });
    const store = this.storeFactory(next);
    try {
      const remote = await store.get();
      if (remote?.envelope) await decryptSnapshot(remote.envelope, cleanPassphrase);
    } catch (error) {
      if (error?.code === "network" || error?.retryable) {
        throw new SyncError("暂时无法连接 GitHub，请检查网络后重试", {
          code: error.code || "network",
          retryable: true,
        });
      }
      throw error;
    }
    this.config = next;
    await this.persistConfiguration();
    this.installLifecycle();
    this.ensureAutoPull();
    if (next.remember) await this.clearSessionSecrets();
    else await this.saveSessionSecrets(cleanToken, cleanPassphrase);
    this.retryAttempt = 0;
    this.setStatus({
      state: "ready",
      message: "同步配置已保存，正在合并学习记录",
      configured: true,
      needsCredentials: false,
      pending: true,
    });
    await this.syncNow({ force: true, reason: "configure" });
    return this.getStatus();
  }

  async resumeWithCredentials(token, passphrase, remember = false) {
    if (!this.config) await this.loadConfiguration();
    if (!this.config) throw new SyncError("同步尚未配置", { code: "invalid_config" });
    this.config = normalizeConfig({
      ...this.config,
      token: String(token || "").trim(),
      passphrase: String(passphrase || ""),
      remember: Boolean(remember),
    });
    return this.configure({
      token: this.config.token,
      passphrase: this.config.passphrase,
      remember: this.config.remember,
      repo: this.config.repo,
      branch: this.config.branch,
      filePath: this.config.filePath,
    });
  }

  installLifecycle() {
    if (this.listenersInstalled || !this.eventTarget?.addEventListener) return;
    this.listenersInstalled = true;
    this.eventTarget.addEventListener("online", () => {
      this.retryAttempt = 0;
      this.scheduleSync("online", { immediate: true });
    });
    this.eventTarget.addEventListener("focus", () => this.syncNow({ reason: "focus" }));
    this.eventTarget.addEventListener("visibilitychange", () => {
      if (globalThis.document?.visibilityState === "visible") {
        this.syncNow({ reason: "visible" });
      } else {
        this.syncNow({ reason: "hidden", force: true });
      }
    });
    this.eventTarget.addEventListener("pagehide", () => {
      this.syncNow({ reason: "pagehide", force: true });
    });
    this.eventTarget.addEventListener("storage", (event) => {
      if (this.isRelevantStorageKey(event.key)) this.scheduleSync("storage");
    });
    this.eventTarget.addEventListener(CHANGED_EVENT, () => this.scheduleSync("event"));
    this.ensureAutoPull();
  }

  ensureAutoPull() {
    if (
      this.autoPullTimer
      || this.autoPullMs <= 0
      || typeof setInterval !== "function"
    ) {
      return;
    }
    this.autoPullTimer = setInterval(
      () => this.syncNow({ reason: "interval" }),
      this.autoPullMs
    );
  }

  isRelevantStorageKey(key) {
    if (!key) return false;
    if (this.reviewKeySet.has(key)) return true;
    if (key === "cipian:progress" || key === "cipian:last-pack") return true;
    if (key === "cipian:wordbook-v1") return true;
    if (key.startsWith("vocab-reader:") && !key.startsWith("vocab-reader-translations:")) {
      return true;
    }
    if (
      !this.reviewKeySet.size
      && !key.startsWith("cipian:")
      && key !== "cipian-review-theme"
    ) {
      return true;
    }
    return false;
  }

  async init() {
    if (this.initialized) return this.getStatus();
    this.initialized = true;
    await this.loadConfiguration();
    this.installLifecycle();
    const lastSync = await this.metaStore.get(LAST_SYNC_KEY);
    if (lastSync?.syncedAt) {
      this.setStatus({
        lastSyncedAt: lastSync.syncedAt,
        summary: lastSync.summary || this.status.summary,
      });
    }
    if (configIsComplete(this.config)) {
      this.setStatus({
        state: "ready",
        message: "正在检查远端学习记录",
        configured: true,
        needsCredentials: false,
      });
      setTimeout(() => this.syncNow({ reason: "start" }), 0);
    }
    return this.getStatus();
  }

  scheduleSync(reason = "change", { immediate = false } = {}) {
    if (!this.initialized) return;
    if (this.applyingState) return;
    if (!configIsComplete(this.config)) return;
    this.setStatus({
      state: "pending",
      message: "有学习记录等待同步",
      pending: true,
      configured: true,
    });
    clearTimeout(this.debounceTimer);
    if (immediate) {
      this.syncNow({ reason, force: true });
      return;
    }
    if (!this.maxTimer) {
      this.maxTimer = setTimeout(() => {
        this.maxTimer = null;
        this.syncNow({ reason: `${reason}:max-wait` });
      }, this.maxWaitMs);
    }
    this.debounceTimer = setTimeout(() => {
      clearTimeout(this.maxTimer);
      this.maxTimer = null;
      this.syncNow({ reason });
    }, this.debounceMs);
  }

  async syncNow({ reason = "manual", force = false } = {}) {
    if (!this.initialized) await this.init();
    if (!this.config) {
      this.setStatus({
        state: "unconfigured",
        message: "尚未开启跨设备同步",
        configured: false,
        needsCredentials: false,
        pending: false,
      });
      return this.getStatus();
    }
    if (!configIsComplete(this.config)) {
      this.setStatus({
        state: "needs_credentials",
        message: "这台设备还需要输入 GitHub 令牌和同步口令",
        configured: true,
        needsCredentials: true,
        pending: false,
      });
      return this.getStatus();
    }
    if (!force && !this.onlineProvider()) {
      this.setStatus({
        state: "offline",
        message: "当前离线，学习记录会保存在本机",
        pending: true,
      });
      return this.getStatus();
    }
    if (this.syncing) {
      this.pendingRequested = true;
      return this.currentPromise || this.getStatus();
    }

    this.syncing = true;
    this.pendingRequested = false;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.lastAppliedKeys = [];
    this.setStatus({
      state: "syncing",
      message: "正在合并并加密学习记录",
      configured: true,
      needsCredentials: false,
      pending: false,
      detail: reason,
    });

    this.currentPromise = (async () => {
      let appliedResult = { changedKeys: [], changed: false };
      let hadFailure = null;
      try {
        const reviewKeys = await this.ensureReviewKeys();
        const storedBaseline = await this.metaStore.get(BASELINE_KEY);
        const baselinePresent = Boolean(storedBaseline);
        const baseline = storedBaseline || {};
        let cache = normalizeCachedSnapshot(await this.metaStore.get(CACHE_KEY));
        const current = readLogicalState(this.storage, { reviewKeys });
        const now = this.now().toISOString();
        const localChanges = buildLocalChanges(current, baseline, {
          deviceId: this.config.deviceId,
          now,
        });
        cache = mergeSnapshots(cache, localChanges);
        await this.metaStore.set(CACHE_KEY, cache);

        const store = this.storeFactory(this.config);
        let remoteFile = null;
        let merged = cache;
        let remote = emptySnapshot();
        let uploadResult = null;

        for (let attempt = 0; attempt < 3; attempt += 1) {
          remoteFile = await store.get();
          remote = remoteFile
            ? await decryptSnapshot(remoteFile.envelope, this.config.passphrase)
            : emptySnapshot();
          merged = !baselinePresent && remoteFile
            ? mergeFirstRemoteState(remote, cache)
            : mergeSnapshots(remote, cache);
          appliedResult = applyLogicalState(this.storage, merged, { reviewKeys });
          this.lastAppliedKeys = appliedResult.changedKeys;
          cache = merged;
          await this.metaStore.set(CACHE_KEY, merged);
          const afterApply = readLogicalState(this.storage, { reviewKeys });
          await this.metaStore.set(BASELINE_KEY, afterApply);

          if (remoteFile && deepEqual(remote.records, merged.records)) {
            uploadResult = { skipped: true };
            break;
          }
          const envelope = await encryptSnapshot(merged, this.config.passphrase, {
            iterations: this.config.kdfIterations,
            salt: this.config.salt,
          });
          try {
            uploadResult = await store.put(envelope, remoteFile?.sha || "");
            break;
          } catch (error) {
            if (error?.code === "conflict" && attempt < 2) {
              this.setStatus({
                state: "syncing",
                message: "另一台设备刚更新过，正在重新合并",
                detail: "conflict-retry",
              });
              continue;
            }
            throw error;
          }
        }

        const syncedAt = this.now().toISOString();
        const summary = summarizeSnapshot(cache);
        await this.metaStore.set(LAST_SYNC_KEY, {
          syncedAt,
          summary,
          reason,
          conflictRetries: 0,
          uploadSkipped: Boolean(uploadResult?.skipped),
        });
        this.retryAttempt = 0;
        this.lastPullAt = Date.now();
        this.setStatus({
          state: "synced",
          message: "学习记录已同步",
          detail: uploadResult?.skipped ? "远端无变化" : "已更新私有加密快照",
          configured: true,
          needsCredentials: false,
          pending: false,
          lastSyncedAt: syncedAt,
          summary,
        });
      } catch (error) {
        hadFailure = error;
        const next = errorStatus(error);
        this.setStatus({
          state: next.state,
          message: next.message,
          detail: error?.code || "",
          configured: true,
          needsCredentials: false,
          pending: next.state === "offline",
        });
        if (error?.retryable) this.scheduleRetry(reason);
      } finally {
        this.syncing = false;
        this.currentPromise = null;
        if (appliedResult.changed || this.lastAppliedKeys.length) {
          try {
            this.applyingState = true;
            this.eventTarget?.dispatchEvent?.(
              typeof CustomEvent === "function"
                ? new CustomEvent(APPLIED_EVENT, {
                  detail: { changedKeys: this.lastAppliedKeys, reason },
                })
                : new Event(APPLIED_EVENT)
            );
          } catch {
            /* apply notification is non-fatal */
          } finally {
            this.applyingState = false;
          }
        }
        if (this.pendingRequested) {
          this.pendingRequested = false;
          setTimeout(() => this.syncNow({ reason: "queued" }), 0);
        }
      }
      if (hadFailure) return this.getStatus();
      return this.getStatus();
    })();
    return this.currentPromise;
  }

  scheduleRetry(reason) {
    if (!configIsComplete(this.config)) return;
    const delays = [5_000, 15_000, 60_000, 5 * 60_000];
    const delay = delays[Math.min(this.retryAttempt, delays.length - 1)];
    this.retryAttempt += 1;
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(
      () => this.syncNow({ reason: `${reason}:retry`, force: true }),
      delay
    );
  }

  async disconnect({ clearLocal = false } = {}) {
    clearTimeout(this.debounceTimer);
    clearTimeout(this.maxTimer);
    clearTimeout(this.retryTimer);
    clearInterval(this.autoPullTimer);
    this.debounceTimer = null;
    this.maxTimer = null;
    this.retryTimer = null;
    this.autoPullTimer = null;
    await this.clearSessionSecrets();
    for (const key of [CONFIG_KEY, BASELINE_KEY, CACHE_KEY, LAST_SYNC_KEY]) {
      await this.metaStore.delete(key);
    }
    if (clearLocal) {
      for (const key of this.knownLocalKeys()) this.storage.removeItem(key);
    }
    this.config = null;
    this.setStatus({
      state: "unconfigured",
      message: "已停止跨设备同步",
      detail: "远端加密快照未删除",
      configured: false,
      needsCredentials: false,
      pending: false,
      lastSyncedAt: null,
      summary: null,
    });
    return this.getStatus();
  }

  knownLocalKeys() {
    const keys = [
      "cipian:progress",
      "cipian:last-pack",
      "cipian:wordbook-v1",
      ...this.reviewKeys,
    ];
    for (let index = 0; index < Number(this.storage.length || 0); index += 1) {
      const key = this.storage.key(index);
      if (
        typeof key === "string"
        && key.startsWith("vocab-reader:")
        && !key.startsWith("vocab-reader-translations:")
      ) {
        keys.push(key);
      }
    }
    return [...new Set(keys)];
  }
}

function normalizeCachedSnapshot(value) {
  if (!value) return emptySnapshot();
  return mergeSnapshots(value);
}

export function loadSyncFormValues(engine) {
  const config = engine?.getStatus()?.config;
  return {
    repo: config?.repo || DEFAULT_SYNC_REPO,
    configured: Boolean(config),
    remember: config?.remember ?? true,
  };
}

export function createLearningSyncManager(options = {}) {
  return new LearningSyncEngine(options);
}

if (globalThis.window && !globalThis.window.CipianLearningSync) {
  globalThis.window.CipianLearningSync = {
    LearningSyncEngine,
    createLearningSyncManager,
  };
}
