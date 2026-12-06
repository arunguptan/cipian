export const SYNC_SCHEMA = 1;
export const SNAPSHOT_FORMAT = "cipian-private-learning-state";
export const ENVELOPE_FORMAT = "cipian-learning-envelope";
export const DEFAULT_KDF_ITERATIONS = 210_000;

const SNAPSHOT_AAD = new TextEncoder().encode("cipian-learning-state-v1");
const READER_SETTING_FIELDS = [
  "theme",
  "viewMode",
  "readerFontSize",
  "sidebarCollapsed",
];

export class SyncError extends Error {
  constructor(message, { code = "sync_error", status = 0, retryable = false } = {}) {
    super(message);
    this.name = "SyncError";
    this.code = code;
    this.status = status;
    this.retryable = retryable;
  }
}

export class SyncDecryptionError extends SyncError {
  constructor(message = "同步口令不正确或远端快照损坏") {
    super(message, { code: "decrypt", retryable: false });
    this.name = "SyncDecryptionError";
  }
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function cloneJson(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function sortedJsonValue(value) {
  if (Array.isArray(value)) return value.map(sortedJsonValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sortedJsonValue(value[key])])
  );
}

export function canonicalJson(value) {
  return JSON.stringify(sortedJsonValue(value));
}

export function deepEqual(left, right) {
  return canonicalJson(left) === canonicalJson(right);
}

function isValidTimestamp(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function timestampMs(value) {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function compareRecords(left, right) {
  const timeOrder = timestampMs(left?.updatedAt) - timestampMs(right?.updatedAt);
  if (timeOrder) return timeOrder;
  const leftDevice = String(left?.deviceId || "");
  const rightDevice = String(right?.deviceId || "");
  if (leftDevice !== rightDevice) return leftDevice.localeCompare(rightDevice);
  return canonicalJson(left).localeCompare(canonicalJson(right));
}

function normalizeRecord(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    throw new SyncError("同步快照包含无效记录", { code: "invalid_snapshot" });
  }
  if (!isValidTimestamp(record.updatedAt) || typeof record.deviceId !== "string") {
    throw new SyncError("同步记录缺少有效版本信息", {
      code: "invalid_snapshot",
    });
  }
  if (record.deleted === true) {
    return {
      deleted: true,
      updatedAt: record.updatedAt,
      deviceId: record.deviceId,
    };
  }
  if (!hasOwn(record, "value")) {
    throw new SyncError("同步记录既没有值也不是删除标记", {
      code: "invalid_snapshot",
    });
  }
  return {
    value: cloneJson(record.value),
    updatedAt: record.updatedAt,
    deviceId: record.deviceId,
  };
}

export function normalizeSnapshot(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new SyncError("同步快照格式无效", { code: "invalid_snapshot" });
  }
  if (input.format !== SNAPSHOT_FORMAT || input.schema !== SYNC_SCHEMA) {
    throw new SyncError("同步快照版本不受支持", {
      code: "unsupported_snapshot",
    });
  }
  if (!input.records || typeof input.records !== "object" || Array.isArray(input.records)) {
    throw new SyncError("同步快照缺少记录表", { code: "invalid_snapshot" });
  }
  const records = {};
  for (const key of Object.keys(input.records).sort()) {
    records[key] = normalizeRecord(input.records[key]);
  }
  return {
    format: SNAPSHOT_FORMAT,
    schema: SYNC_SCHEMA,
    updatedAt: isValidTimestamp(input.updatedAt) ? input.updatedAt : null,
    records,
  };
}

export function emptySnapshot() {
  return {
    format: SNAPSHOT_FORMAT,
    schema: SYNC_SCHEMA,
    updatedAt: null,
    records: {},
  };
}

export function mergeSnapshots(...inputs) {
  const merged = emptySnapshot();
  let latest = 0;
  for (const input of inputs.filter(Boolean)) {
    const snapshot = normalizeSnapshot(input);
    if (timestampMs(snapshot.updatedAt) > latest) latest = timestampMs(snapshot.updatedAt);
    for (const [key, record] of Object.entries(snapshot.records)) {
      if (!merged.records[key] || compareRecords(record, merged.records[key]) > 0) {
        merged.records[key] = normalizeRecord(record);
      }
      latest = Math.max(latest, timestampMs(record.updatedAt));
    }
  }
  merged.updatedAt = latest ? new Date(latest).toISOString() : null;
  return merged;
}

function storageKeys(storage) {
  const keys = [];
  for (let index = 0; index < Number(storage.length || 0); index += 1) {
    const key = storage.key(index);
    if (typeof key === "string") keys.push(key);
  }
  if (!keys.length && typeof storage.keys === "function") {
    return [...storage.keys()];
  }
  return keys;
}

function parseJson(value, fallback) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function hashString(value) {
  let hash = 2166136261;
  const text = String(value);
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function markSegments(mark) {
  if (Array.isArray(mark?.segments) && mark.segments.length) return mark.segments;
  if (mark && typeof mark === "object") {
    return [
      {
        blockId: mark.blockId,
        start: mark.start,
        end: mark.end,
        section: mark.section,
        text: mark.text,
      },
    ];
  }
  return [];
}

function markId(storeKey, mark) {
  if (typeof mark?.id === "string" && mark.id) return mark.id;
  const segments = markSegments(mark).map((segment) => [
    segment.blockId || "",
    segment.start ?? "",
    segment.end ?? "",
    segment.section || "",
  ]);
  return `legacy-${hashString(canonicalJson({
    storeKey,
    articleId: mark?.articleId || "",
    kind: mark?.kind || "",
    segments,
  }))}`;
}

export function reviewRecordKey(storageKey, wordKey) {
  return `review:${encodeURIComponent(storageKey)}:${encodeURIComponent(wordKey)}`;
}

export function wordbookRecordKey(id) {
  return `wordbook:${encodeURIComponent(id)}`;
}

export function progressRecordKey(packId) {
  return `progress:opened:${encodeURIComponent(packId)}`;
}

export function readerRecordKey(storeKey, type, id) {
  return `reader:${encodeURIComponent(storeKey)}:${type}:${encodeURIComponent(id)}`;
}

const LAST_PACK_RECORD_KEY = "last-pack";

function parseReviewKey(key) {
  if (!key.startsWith("review:")) return null;
  const rest = key.slice("review:".length);
  const separator = rest.indexOf(":");
  if (separator < 0) return null;
  return {
    storageKey: decodeURIComponent(rest.slice(0, separator)),
    wordKey: decodeURIComponent(rest.slice(separator + 1)),
  };
}

function parseWordbookKey(key) {
  if (!key.startsWith("wordbook:")) return null;
  return decodeURIComponent(key.slice("wordbook:".length));
}

function parseProgressKey(key) {
  if (!key.startsWith("progress:opened:")) return null;
  return decodeURIComponent(key.slice("progress:opened:".length));
}

function parseReaderKey(key) {
  if (!key.startsWith("reader:")) return null;
  const rest = key.slice("reader:".length);
  const first = rest.indexOf(":");
  if (first < 0) return null;
  const storeKey = decodeURIComponent(rest.slice(0, first));
  const remainder = rest.slice(first + 1);
  const second = remainder.indexOf(":");
  if (second < 0) return null;
  const type = remainder.slice(0, second);
  if (!["mark", "read", "setting"].includes(type)) return null;
  return {
    storeKey,
    type,
    id: decodeURIComponent(remainder.slice(second + 1)),
  };
}

export function readLogicalState(storage, { reviewKeys = [] } = {}) {
  const records = {};
  const add = (key, value) => {
    records[key] = cloneJson(value);
  };

  for (const storageKey of reviewKeys) {
    const words = parseJson(storage.getItem(storageKey) || "[]", []);
    if (!Array.isArray(words)) continue;
    for (const wordKey of new Set(words.filter((word) => typeof word === "string"))) {
      add(reviewRecordKey(storageKey, wordKey), true);
    }
  }

  const wordbook = parseJson(storage.getItem("cipian:wordbook-v1") || "{}", {});
  if (wordbook?.entries && typeof wordbook.entries === "object") {
    for (const [fallbackId, entry] of Object.entries(wordbook.entries)) {
      if (!entry || typeof entry !== "object") continue;
      const id = typeof entry.id === "string" && entry.id ? entry.id : fallbackId;
      add(wordbookRecordKey(id), { ...entry, id });
    }
  }

  const progress = parseJson(storage.getItem("cipian:progress") || "{}", {});
  if (progress?.opened && typeof progress.opened === "object") {
    for (const [packId, openedAt] of Object.entries(progress.opened)) {
      if (typeof openedAt === "string") add(progressRecordKey(packId), openedAt);
    }
  }

  const lastPackRaw = storage.getItem("cipian:last-pack");
  if (lastPackRaw != null) {
    const lastPack = parseJson(lastPackRaw, null);
    if (typeof lastPack === "string") add(LAST_PACK_RECORD_KEY, lastPack);
  }

  for (const storeKey of storageKeys(storage)) {
    if (
      !storeKey.startsWith("vocab-reader:")
      || storeKey.startsWith("vocab-reader-translations:")
    ) {
      continue;
    }
    const reader = parseJson(storage.getItem(storeKey) || "{}", {});
    if (!reader || typeof reader !== "object") continue;
    if (Array.isArray(reader.marks)) {
      for (const originalMark of reader.marks) {
        if (!originalMark || typeof originalMark !== "object") continue;
        const mark = cloneJson(originalMark);
        mark.id = markId(storeKey, mark);
        add(readerRecordKey(storeKey, "mark", mark.id), mark);
      }
    }
    if (Array.isArray(reader.readArticles)) {
      for (const articleId of new Set(
        reader.readArticles.filter((item) => typeof item === "string")
      )) {
        add(readerRecordKey(storeKey, "read", articleId), true);
      }
    }
    for (const field of READER_SETTING_FIELDS) {
      if (hasOwn(reader, field)) {
        add(readerRecordKey(storeKey, "setting", field), reader[field]);
      }
    }
  }

  return records;
}

function localChangeTimestamp(key, value, now) {
  if (parseReaderKey(key)?.type === "mark" && isValidTimestamp(value?.createdAt)) {
    return value.createdAt;
  }
  return now;
}

export function buildLocalChanges(current, baseline, {
  deviceId,
  now = new Date().toISOString(),
} = {}) {
  if (!deviceId) throw new SyncError("缺少同步设备 ID", { code: "invalid_config" });
  if (!isValidTimestamp(now)) throw new SyncError("同步时间无效", { code: "invalid_config" });
  const changes = emptySnapshot();
  const keys = new Set([...Object.keys(current), ...Object.keys(baseline)]);
  let latest = 0;

  for (const key of [...keys].sort()) {
    const currentHas = hasOwn(current, key);
    const baselineHas = hasOwn(baseline, key);
    if (currentHas === baselineHas && (!currentHas || deepEqual(current[key], baseline[key]))) {
      continue;
    }
    if (currentHas) {
      const updatedAt = localChangeTimestamp(
        key,
        current[key],
        isValidTimestamp(now) ? now : new Date().toISOString()
      );
      changes.records[key] = {
        value: cloneJson(current[key]),
        updatedAt,
        deviceId,
      };
      latest = Math.max(latest, timestampMs(updatedAt));
    } else {
      changes.records[key] = {
        deleted: true,
        updatedAt: now,
        deviceId,
      };
      latest = Math.max(latest, timestampMs(now));
    }
  }
  changes.updatedAt = latest ? new Date(latest).toISOString() : null;
  return changes;
}

function writeIfChanged(storage, key, nextValue, changedKeys) {
  const current = storage.getItem(key);
  if (nextValue == null) {
    if (current != null) {
      storage.removeItem(key);
      changedKeys.push(key);
    }
    return;
  }
  const serialized = typeof nextValue === "string" ? nextValue : JSON.stringify(nextValue);
  if (current !== serialized) {
    storage.setItem(key, serialized);
    changedKeys.push(key);
  }
}

export function applyLogicalState(storage, snapshotInput, { reviewKeys = [] } = {}) {
  const snapshot = normalizeSnapshot(snapshotInput);
  const live = Object.entries(snapshot.records)
    .filter(([, record]) => record.deleted !== true)
    .map(([key, record]) => [key, record.value]);
  const allKeys = Object.keys(snapshot.records);
  const changedKeys = [];

  const reviewGroups = new Map();
  for (const key of allKeys) {
    const parsed = parseReviewKey(key);
    if (!parsed || !reviewKeys.includes(parsed.storageKey)) continue;
    if (!reviewGroups.has(parsed.storageKey)) reviewGroups.set(parsed.storageKey, []);
  }
  for (const [key, value] of live) {
    const parsed = parseReviewKey(key);
    if (!parsed || !reviewKeys.includes(parsed.storageKey) || value !== true) continue;
    reviewGroups.get(parsed.storageKey)?.push(parsed.wordKey);
  }
  for (const [storageKey, words] of reviewGroups) {
    writeIfChanged(
      storage,
      storageKey,
      JSON.stringify([...new Set(words)].sort((left, right) => left.localeCompare(right))),
      changedKeys
    );
  }

  const wordbookKeys = allKeys.filter((key) => parseWordbookKey(key) != null);
  if (wordbookKeys.length) {
    const entries = {};
    for (const [key, value] of live) {
      const id = parseWordbookKey(key);
      if (id == null || !value || typeof value !== "object") continue;
      entries[id] = { ...value, id: value.id || id };
    }
    const sortedEntries = Object.fromEntries(
      Object.entries(entries).sort(([left], [right]) => left.localeCompare(right))
    );
    writeIfChanged(
      storage,
      "cipian:wordbook-v1",
      JSON.stringify({ schema: 1, entries: sortedEntries }),
      changedKeys
    );
  }

  const progressKeys = allKeys.filter((key) => parseProgressKey(key) != null);
  if (progressKeys.length) {
    const opened = {};
    for (const [key, value] of live) {
      const packId = parseProgressKey(key);
      if (packId != null && typeof value === "string") opened[packId] = value;
    }
    writeIfChanged(
      storage,
      "cipian:progress",
      JSON.stringify({ opened }),
      changedKeys
    );
  }

  if (hasOwn(snapshot.records, LAST_PACK_RECORD_KEY)) {
    const record = snapshot.records[LAST_PACK_RECORD_KEY];
    writeIfChanged(
      storage,
      "cipian:last-pack",
      record.deleted ? null : JSON.stringify(record.value),
      changedKeys
    );
  }

  const readerGroups = new Map();
  for (const key of allKeys) {
    const parsed = parseReaderKey(key);
    if (!parsed) continue;
    if (!readerGroups.has(parsed.storeKey)) {
      readerGroups.set(parsed.storeKey, {
        hasMarks: false,
        hasReads: false,
        hasSettings: false,
      });
    }
    const flags = readerGroups.get(parsed.storeKey);
    if (parsed.type === "mark") flags.hasMarks = true;
    if (parsed.type === "read") flags.hasReads = true;
    if (parsed.type === "setting") flags.hasSettings = true;
  }

  for (const [storeKey, flags] of readerGroups) {
    const currentRaw = storage.getItem(storeKey);
    const base = parseJson(currentRaw || "{}", {});
    const reader = base && typeof base === "object" ? { ...base } : {};
    if (flags.hasMarks) {
      const marks = [];
      for (const [key, value] of live) {
        const parsed = parseReaderKey(key);
        if (parsed?.storeKey !== storeKey || parsed.type !== "mark") continue;
        if (value && typeof value === "object") {
          marks.push({ ...value, id: value.id || parsed.id });
        }
      }
      marks.sort((left, right) => {
        const timeOrder = String(left.createdAt || "").localeCompare(
          String(right.createdAt || "")
        );
        return timeOrder || String(left.id).localeCompare(String(right.id));
      });
      reader.marks = marks;
    }
    if (flags.hasReads) {
      const readArticles = [];
      for (const [key, value] of live) {
        const parsed = parseReaderKey(key);
        if (
          parsed?.storeKey === storeKey
          && parsed.type === "read"
          && value === true
        ) {
          readArticles.push(parsed.id);
        }
      }
      reader.readArticles = [...new Set(readArticles)].sort();
    }
    if (flags.hasSettings) {
      for (const field of READER_SETTING_FIELDS) {
        const key = readerRecordKey(storeKey, "setting", field);
        const record = snapshot.records[key];
        if (!record) continue;
        if (record.deleted) delete reader[field];
        else reader[field] = cloneJson(record.value);
      }
    }
    writeIfChanged(storage, storeKey, reader, changedKeys);
  }

  return {
    changedKeys,
    changed: changedKeys.length > 0,
  };
}

export function summarizeSnapshot(snapshotInput) {
  const snapshot = normalizeSnapshot(snapshotInput);
  const summary = {
    reviews: 0,
    wordbook: 0,
    progress: 0,
    marks: 0,
    readArticles: 0,
    settings: 0,
    tombstones: 0,
    totalRecords: Object.keys(snapshot.records).length,
  };
  for (const [key, record] of Object.entries(snapshot.records)) {
    if (record.deleted) {
      summary.tombstones += 1;
      continue;
    }
    if (parseReviewKey(key)) summary.reviews += 1;
    else if (parseWordbookKey(key) != null) summary.wordbook += 1;
    else if (parseProgressKey(key) != null) summary.progress += 1;
    else {
      const reader = parseReaderKey(key);
      if (reader?.type === "mark") summary.marks += 1;
      if (reader?.type === "read") summary.readArticles += 1;
      if (reader?.type === "setting") summary.settings += 1;
    }
  }
  return summary;
}

function bytesToBase64(bytes) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(text) {
  const binary = atob(String(text || "").replace(/\s+/g, ""));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function textToBase64(text) {
  return bytesToBase64(new TextEncoder().encode(text));
}

function base64ToText(text) {
  return new TextDecoder().decode(base64ToBytes(text));
}

function randomBytes(length) {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

export function generateSaltBase64() {
  return bytesToBase64(randomBytes(16));
}

export function generateDeviceId() {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `device-${bytesToBase64(randomBytes(18)).replace(/[^a-z0-9]/gi, "")}`;
}

async function deriveAesKey(passphrase, salt, iterations) {
  if (!globalThis.crypto?.subtle) {
    throw new SyncError("当前浏览器不支持 Web Crypto，无法加密同步数据", {
      code: "crypto_unavailable",
    });
  }
  if (typeof passphrase !== "string" || passphrase.length < 8) {
    throw new SyncError("同步口令至少需要 8 个字符", { code: "invalid_config" });
  }
  const material = await globalThis.crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  return globalThis.crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt,
      iterations,
      hash: "SHA-256",
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

export async function encryptSnapshot(snapshotInput, passphrase, {
  iterations = DEFAULT_KDF_ITERATIONS,
  salt,
} = {}) {
  const snapshot = normalizeSnapshot(snapshotInput);
  const iterationCount = Number(iterations);
  if (!Number.isInteger(iterationCount) || iterationCount < 1_000) {
    throw new SyncError("PBKDF2 迭代次数无效", { code: "invalid_config" });
  }
  const saltBytes = typeof salt === "string" ? base64ToBytes(salt) : salt;
  if (!(saltBytes instanceof Uint8Array) || saltBytes.length < 16) {
    throw new SyncError("加密盐无效", { code: "invalid_config" });
  }
  const iv = randomBytes(12);
  const key = await deriveAesKey(passphrase, saltBytes, iterationCount);
  const ciphertext = await globalThis.crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: SNAPSHOT_AAD },
    key,
    new TextEncoder().encode(JSON.stringify(snapshot))
  );
  return {
    format: ENVELOPE_FORMAT,
    schema: SYNC_SCHEMA,
    kdf: {
      name: "PBKDF2",
      hash: "SHA-256",
      iterations: iterationCount,
      salt: bytesToBase64(saltBytes),
    },
    cipher: {
      name: "AES-GCM",
      iv: bytesToBase64(iv),
    },
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
  };
}

export async function decryptSnapshot(envelope, passphrase) {
  if (
    !envelope
    || envelope.format !== ENVELOPE_FORMAT
    || envelope.schema !== SYNC_SCHEMA
    || envelope.kdf?.name !== "PBKDF2"
    || envelope.kdf?.hash !== "SHA-256"
    || envelope.cipher?.name !== "AES-GCM"
  ) {
    throw new SyncError("远端同步文件格式不受支持", {
      code: "unsupported_envelope",
    });
  }
  const iterations = Number(envelope.kdf.iterations);
  if (!Number.isInteger(iterations) || iterations < 1_000) {
    throw new SyncError("远端同步文件 KDF 参数无效", {
      code: "invalid_envelope",
    });
  }
  try {
    const key = await deriveAesKey(
      passphrase,
      base64ToBytes(envelope.kdf.salt),
      iterations
    );
    const plaintext = await globalThis.crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: base64ToBytes(envelope.cipher.iv),
        additionalData: SNAPSHOT_AAD,
      },
      key,
      base64ToBytes(envelope.ciphertext)
    );
    return normalizeSnapshot(JSON.parse(new TextDecoder().decode(plaintext)));
  } catch (error) {
    if (error instanceof SyncError) throw error;
    throw new SyncDecryptionError();
  }
}

function githubFileUrl(apiBase, repo, filePath) {
  const encodedPath = String(filePath)
    .split("/")
    .filter(Boolean)
    .map((part) => encodeURIComponent(part))
    .join("/");
  return `${apiBase}/repos/${repo}/contents/${encodedPath}`;
}

async function responseError(response, fallbackCode = "github") {
  let detail = "";
  try {
    const payload = await response.json();
    detail = String(payload?.message || "");
  } catch {
    detail = "";
  }
  if (response.status === 401) {
    return new SyncError("GitHub 令牌无效或已过期", {
      code: "auth",
      status: 401,
    });
  }
  if (response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0") {
    return new SyncError("GitHub API 额度暂时用尽，稍后会自动重试", {
      code: "rate_limit",
      status: 403,
      retryable: true,
    });
  }
  if (response.status === 403) {
    return new SyncError("GitHub 令牌没有同步仓库的 Contents 读写权限", {
      code: "forbidden",
      status: 403,
    });
  }
  if (response.status === 404) {
    return new SyncError("找不到同步仓库或同步文件", {
      code: "not_found",
      status: 404,
    });
  }
  if (response.status === 409) {
    return new SyncError("远端快照已被另一台设备更新", {
      code: "conflict",
      status: 409,
      retryable: true,
    });
  }
  return new SyncError(detail || `GitHub API 请求失败（${response.status}）`, {
    code: fallbackCode,
    status: response.status,
    retryable: response.status === 429 || response.status >= 500,
  });
}

export class GitHubContentsStore {
  constructor({
    repo,
    branch = "main",
    filePath,
    token,
    fetchImpl = globalThis.fetch,
    apiBase = "https://api.github.com",
  }) {
    if (!/^[^/\s]+\/[^/\s]+$/.test(String(repo || ""))) {
      throw new SyncError("同步仓库格式无效", { code: "invalid_config" });
    }
    if (!filePath || !token) {
      throw new SyncError("同步配置不完整", { code: "invalid_config" });
    }
    this.repo = repo;
    this.branch = branch;
    this.filePath = filePath;
    this.token = token;
    this.fetchImpl = fetchImpl;
    this.apiBase = apiBase.replace(/\/+$/, "");
  }

  headers() {
    return {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${this.token}`,
      "Content-Type": "application/json",
      "X-GitHub-Api-Version": "2022-11-28",
    };
  }

  async request(url, options = {}) {
    try {
      return await this.fetchImpl(url, {
        ...options,
        cache: "no-store",
        headers: { ...this.headers(), ...(options.headers || {}) },
      });
    } catch (error) {
      throw new SyncError("网络不可用，稍后会重试", {
        code: "network",
        retryable: true,
      });
    }
  }

  async get() {
    const url = new URL(githubFileUrl(this.apiBase, this.repo, this.filePath));
    url.searchParams.set("ref", this.branch);
    const response = await this.request(url.href);
    if (response.status === 404) return null;
    if (!response.ok) throw await responseError(response);
    const payload = await response.json();
    let encoded = payload.content || "";
    if (!encoded && payload.sha) {
      const blobResponse = await this.request(
        `${this.apiBase}/repos/${this.repo}/git/blobs/${encodeURIComponent(payload.sha)}`
      );
      if (!blobResponse.ok) throw await responseError(blobResponse);
      const blob = await blobResponse.json();
      if (blob.encoding !== "base64" || !blob.content) {
        throw new SyncError("GitHub 返回了无法读取的同步文件", {
          code: "invalid_remote",
        });
      }
      encoded = blob.content;
    }
    try {
      return {
        sha: payload.sha,
        envelope: JSON.parse(base64ToText(encoded)),
      };
    } catch {
      throw new SyncError("远端同步文件不是有效的 JSON", {
        code: "invalid_remote",
      });
    }
  }

  async put(envelope, sha = "") {
    const body = {
      message: "chore(sync): update encrypted learning state",
      content: textToBase64(JSON.stringify(envelope)),
      branch: this.branch,
    };
    if (sha) body.sha = sha;
    const response = await this.request(
      githubFileUrl(this.apiBase, this.repo, this.filePath),
      {
        method: "PUT",
        body: JSON.stringify(body),
      }
    );
    if (!response.ok) throw await responseError(response);
    const payload = await response.json();
    return {
      sha: payload.content?.sha || "",
      commitSha: payload.commit?.sha || "",
    };
  }
}
