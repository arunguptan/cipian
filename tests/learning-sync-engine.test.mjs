import assert from "node:assert/strict";
import test from "node:test";

import { LearningSyncEngine } from "../learning-sync-client.js";
import {
  SyncError,
  emptySnapshot,
  encryptSnapshot,
} from "../learning-sync-core.js";

const REVIEW_KEYS = ["cipian-review:gaokao"];
const TOKEN = "github_pat_123456789012345678901234567890";
const engines = [];

class MemoryStorage {
  constructor(entries = {}) {
    this.values = new Map(Object.entries(entries));
  }

  get length() {
    return this.values.size;
  }

  key(index) {
    return [...this.values.keys()][index] ?? null;
  }

  getItem(key) {
    return this.values.has(key) ? this.values.get(key) : null;
  }

  setItem(key, value) {
    this.values.set(key, String(value));
  }

  removeItem(key) {
    this.values.delete(key);
  }
}

class MemoryMetaStore {
  constructor() {
    this.values = new Map();
  }

  async get(key) {
    return this.values.get(key);
  }

  async set(key, value) {
    this.values.set(key, structuredClone(value));
  }

  async delete(key) {
    this.values.delete(key);
  }
}

class SharedRemote {
  constructor() {
    this.envelope = null;
    this.sha = "";
    this.putCalls = 0;
    this.getCalls = 0;
    this.networkDown = false;
    this.conflictsLeft = 0;
  }

  store() {
    return {
      get: async () => {
        this.getCalls += 1;
        if (this.networkDown) {
          throw new SyncError("网络不可用", { code: "network", retryable: true });
        }
        if (!this.envelope) return null;
        return {
          sha: this.sha,
          envelope: structuredClone(this.envelope),
        };
      },
      put: async (envelope, sha) => {
        this.putCalls += 1;
        if (this.networkDown) {
          throw new SyncError("网络不可用", { code: "network", retryable: true });
        }
        if (this.conflictsLeft > 0) {
          this.conflictsLeft -= 1;
          this.sha = `sha-remote-${this.putCalls}`;
          throw new SyncError("conflict", { code: "conflict", status: 409, retryable: true });
        }
        if ((sha || "") !== this.sha) {
          throw new SyncError("conflict", { code: "conflict", status: 409, retryable: true });
        }
        this.envelope = structuredClone(envelope);
        this.sha = `sha-${this.putCalls}`;
        return { sha: this.sha, commitSha: `commit-${this.putCalls}` };
      },
    };
  }
}

function clock() {
  let tick = 0;
  return () => new Date(Date.UTC(2026, 11, 6, 12, 0, tick++));
}

function makeEngine({
  storage,
  remote,
  metaStore = new MemoryMetaStore(),
  sessionStore = new MemoryStorage(),
  now = clock(),
  storeOverride = null,
  debounceMs = 1,
  maxWaitMs = 5,
}) {
  const engine = new LearningSyncEngine({
    storage,
    metaStore,
    sessionStore,
    eventTarget: null,
    fetchImpl: async () => {
      throw new Error("fetch should not be called in this test");
    },
    storeFactory: storeOverride || (() => remote.store()),
    reviewKeysProvider: async () => REVIEW_KEYS,
    now,
    onlineProvider: () => !remote.networkDown,
    debounceMs,
    maxWaitMs,
    autoPullMs: 0,
    kdfIterations: 2_000,
  });
  engine.reviewKeys = [...REVIEW_KEYS];
  engine.reviewKeySet = new Set(REVIEW_KEYS);
  engines.push(engine);
  return engine;
}

function reviewWords(storage) {
  return JSON.parse(storage.getItem(REVIEW_KEYS[0]) || "[]");
}

test("syncs a phone review word to a second device and propagates deletion", async () => {
  const remote = new SharedRemote();
  const phoneStorage = new MemoryStorage({
    [REVIEW_KEYS[0]]: JSON.stringify(["alpha"]),
    "cipian:wordbook-v1": JSON.stringify({
      schema: 1,
      entries: {
        "gaokao:alpha": {
          id: "gaokao:alpha",
          word: "alpha",
          categoryId: "gaokao",
          addedAt: "2026-12-06T10:00:00.000Z",
        },
      },
    }),
  });
  const desktopStorage = new MemoryStorage();
  const phone = makeEngine({ storage: phoneStorage, remote });
  const desktop = makeEngine({ storage: desktopStorage, remote });

  await phone.configure({
    token: TOKEN,
    passphrase: "shared sync passphrase",
    remember: true,
  });
  assert.deepEqual(reviewWords(phoneStorage), ["alpha"]);
  assert.ok(remote.envelope);

  await desktop.configure({
    token: TOKEN,
    passphrase: "shared sync passphrase",
    remember: true,
  });
  assert.deepEqual(reviewWords(desktopStorage), ["alpha"]);
  assert.equal(
    JSON.parse(desktopStorage.getItem("cipian:wordbook-v1")).entries["gaokao:alpha"]
      .word,
    "alpha"
  );

  desktopStorage.setItem(REVIEW_KEYS[0], JSON.stringify([]));
  desktopStorage.setItem(
    "cipian:wordbook-v1",
    JSON.stringify({ schema: 1, entries: {} })
  );
  await desktop.syncNow({ force: true, reason: "desktop-delete" });

  await phone.syncNow({ force: true, reason: "phone-pull-delete" });
  assert.deepEqual(reviewWords(phoneStorage), []);
  assert.deepEqual(
    JSON.parse(phoneStorage.getItem("cipian:wordbook-v1")).entries,
    {}
  );
});

test("a first sync keeps a remote tombstone from being revived by a local seed", async () => {
  const remote = new SharedRemote();
  const passphrase = "shared sync passphrase";
  remote.envelope = await encryptSnapshot(
    {
      ...emptySnapshot(),
      updatedAt: "2026-12-01T10:00:00.000Z",
      records: {
        "review:cipian-review%3Agaokao:alpha": {
          deleted: true,
          updatedAt: "2026-12-01T10:00:00.000Z",
          deviceId: "phone",
        },
        "wordbook:gaokao%3Aalpha": {
          deleted: true,
          updatedAt: "2026-12-01T10:00:00.000Z",
          deviceId: "phone",
        },
      },
    },
    passphrase,
    {
      iterations: 2_000,
      salt: btoa("1234567890abcdef"),
    }
  );
  remote.sha = "remote-sha";
  const storage = new MemoryStorage({
    [REVIEW_KEYS[0]]: JSON.stringify(["alpha"]),
    "cipian:wordbook-v1": JSON.stringify({
      schema: 1,
      entries: {
        "gaokao:alpha": {
          id: "gaokao:alpha",
          word: "alpha",
          categoryId: "gaokao",
          addedAt: "2026-12-06T10:00:00.000Z",
        },
      },
    }),
  });
  const engine = makeEngine({ storage, remote });

  await engine.configure({
    token: TOKEN,
    passphrase,
    remember: true,
  });

  assert.deepEqual(reviewWords(storage), []);
  assert.deepEqual(
    JSON.parse(storage.getItem("cipian:wordbook-v1")).entries,
    {}
  );
  assert.equal(remote.sha, "remote-sha");
  assert.equal(remote.putCalls, 0);
});

test("a wrong passphrase fails closed without changing the remote snapshot", async () => {
  const remote = new SharedRemote();
  const first = makeEngine({
    storage: new MemoryStorage({
      [REVIEW_KEYS[0]]: JSON.stringify(["alpha"]),
    }),
    remote,
  });
  await first.configure({
    token: TOKEN,
    passphrase: "correct passphrase",
    remember: true,
  });
  const beforeSha = remote.sha;
  const beforeEnvelope = JSON.stringify(remote.envelope);

  const second = makeEngine({
    storage: new MemoryStorage(),
    remote,
  });
  await assert.rejects(
    () =>
      second.configure({
        token: TOKEN,
        passphrase: "wrong passphrase",
        remember: true,
      }),
    /口令不正确|解密失败/
  );

  assert.equal(remote.sha, beforeSha);
  assert.equal(JSON.stringify(remote.envelope), beforeEnvelope);
  assert.equal(second.config, null);
});

test("offline changes remain local and upload after reconnect", async () => {
  const remote = new SharedRemote();
  const phoneStorage = new MemoryStorage({
    [REVIEW_KEYS[0]]: JSON.stringify(["alpha"]),
  });
  const desktopStorage = new MemoryStorage();
  const phone = makeEngine({ storage: phoneStorage, remote });
  const desktop = makeEngine({ storage: desktopStorage, remote });

  await phone.configure({
    token: TOKEN,
    passphrase: "shared sync passphrase",
    remember: true,
  });
  remote.networkDown = true;
  phoneStorage.setItem(REVIEW_KEYS[0], JSON.stringify(["alpha", "beta"]));
  const offlineStatus = await phone.syncNow({ force: true, reason: "offline" });
  assert.equal(offlineStatus.state, "offline");
  assert.deepEqual(reviewWords(phoneStorage), ["alpha", "beta"]);

  remote.networkDown = false;
  await phone.syncNow({ force: true, reason: "reconnect" });
  await desktop.configure({
    token: TOKEN,
    passphrase: "shared sync passphrase",
    remember: true,
  });
  assert.deepEqual(reviewWords(desktopStorage), ["alpha", "beta"]);
});

test("retries a GitHub conflict by pulling and merging again", async () => {
  const remote = new SharedRemote();
  const storage = new MemoryStorage({
    [REVIEW_KEYS[0]]: JSON.stringify(["alpha"]),
  });
  const engine = makeEngine({ storage, remote });

  await engine.configure({
    token: TOKEN,
    passphrase: "shared sync passphrase",
    remember: true,
  });
  remote.conflictsLeft = 1;
  storage.setItem(REVIEW_KEYS[0], JSON.stringify(["alpha", "beta"]));
  const status = await engine.syncNow({ force: true, reason: "conflict-test" });

  assert.equal(status.state, "synced");
  assert.ok(remote.putCalls >= 2);
  assert.ok(remote.envelope);
  assert.deepEqual(reviewWords(storage), ["alpha", "beta"]);
});

test("public status never contains the token or passphrase", async () => {
  const remote = new SharedRemote();
  const engine = makeEngine({
    storage: new MemoryStorage({
      [REVIEW_KEYS[0]]: JSON.stringify(["alpha"]),
    }),
    remote,
  });
  await engine.configure({
    token: TOKEN,
    passphrase: "do not expose this phrase",
    remember: true,
  });

  const serialized = JSON.stringify(engine.getStatus());

  assert.equal(serialized.includes(TOKEN), false);
  assert.equal(serialized.includes("do not expose this phrase"), false);
});

test.after(async () => {
  for (const engine of engines) {
    await engine.disconnect();
  }
});
