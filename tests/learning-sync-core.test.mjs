import assert from "node:assert/strict";
import test from "node:test";

import {
  GitHubContentsStore,
  applyLogicalState,
  buildLocalChanges,
  decryptSnapshot,
  emptySnapshot,
  encryptSnapshot,
  mergeSnapshots,
  readLogicalState,
  summarizeSnapshot,
} from "../learning-sync-core.js";

const REVIEW_KEYS = ["cipian-review:gaokao", "cipian-review:cet6"];
const READER_KEY = "vocab-reader:batch-645";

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

function seedStorage() {
  return new MemoryStorage({
    "cipian-review:gaokao": JSON.stringify(["alpha", "beta"]),
    "cipian-review:cet6": JSON.stringify(["gamma"]),
    "cipian:wordbook-v1": JSON.stringify({
      schema: 1,
      entries: {
        "gaokao:alpha": {
          id: "gaokao:alpha",
          word: "alpha",
          categoryId: "gaokao",
          addedAt: "2026-12-01T08:00:00.000Z",
        },
      },
    }),
    "cipian:progress": JSON.stringify({
      opened: {
        "2026-12-04-645": "2026-12-04T09:00:00.000Z",
      },
    }),
    "cipian:last-pack": JSON.stringify("2026-12-04-645"),
    [READER_KEY]: JSON.stringify({
      marks: [
        {
          id: "mark-1",
          kind: "marker",
          articleId: "A01",
          text: "public memory",
          createdAt: "2026-12-04T10:00:00.000Z",
          segments: [
            { blockId: "A01-P1-S1-en", start: 0, end: 13, text: "public memory" },
          ],
        },
      ],
      readArticles: ["A01", "A02"],
      readerFontSize: 19,
      viewMode: "bilingual",
      sidebarCollapsed: false,
      theme: "dark",
    }),
  });
}

function record(value, updatedAt, deviceId = "device-a") {
  return { value, updatedAt, deviceId };
}

test("reads the scoped learning state without caches or content configuration", () => {
  const storage = seedStorage();
  storage.setItem("cipian:content-source", "https://example.com/content");
  storage.setItem("vocab-reader-translations:batch-645", JSON.stringify({ hello: "你好" }));

  const logic = readLogicalState(storage, { reviewKeys: REVIEW_KEYS });

  assert.equal(logic["review:cipian-review%3Agaokao:alpha"], true);
  assert.equal(logic["review:cipian-review%3Agaokao:beta"], true);
  assert.equal(logic["review:cipian-review%3Acet6:gamma"], true);
  assert.equal(logic["wordbook:gaokao%3Aalpha"].word, "alpha");
  assert.equal(logic["progress:opened:2026-12-04-645"], "2026-12-04T09:00:00.000Z");
  assert.equal(logic["last-pack"], "2026-12-04-645");
  assert.equal(logic["reader:vocab-reader%3Abatch-645:mark:mark-1"].kind, "marker");
  assert.equal(logic["reader:vocab-reader%3Abatch-645:read:A01"], true);
  assert.equal(logic["reader:vocab-reader%3Abatch-645:setting:viewMode"], "bilingual");
  assert.equal(Object.keys(logic).some((key) => key.includes("content-source")), false);
  assert.equal(Object.keys(logic).some((key) => key.includes("translations")), false);
});

test("turns removed review words and marks into tombstones", () => {
  const storage = seedStorage();
  const baseline = readLogicalState(storage, { reviewKeys: REVIEW_KEYS });
  storage.setItem("cipian-review:gaokao", JSON.stringify(["alpha"]));
  storage.setItem(
    READER_KEY,
    JSON.stringify({
      marks: [],
      readArticles: ["A01"],
      readerFontSize: 19,
      viewMode: "bilingual",
      sidebarCollapsed: false,
      theme: "dark",
    })
  );
  const current = readLogicalState(storage, { reviewKeys: REVIEW_KEYS });
  const changes = buildLocalChanges(current, baseline, {
    deviceId: "device-b",
    now: "2026-12-06T12:00:00.000Z",
  });

  assert.equal(changes.records["review:cipian-review%3Agaokao:beta"].deleted, true);
  assert.equal(
    changes.records["reader:vocab-reader%3Abatch-645:mark:mark-1"].deleted,
    true
  );
  assert.equal(
    changes.records["reader:vocab-reader%3Abatch-645:read:A02"].deleted,
    true
  );
  assert.equal(changes.records["review:cipian-review%3Agaokao:alpha"], undefined);
});

test("merges concurrent device additions as a union", () => {
  const left = {
    ...emptySnapshot(),
    records: {
      "review:cipian-review%3Agaokao:alpha": record(
        true,
        "2026-12-06T10:00:00.000Z",
        "phone"
      ),
    },
  };
  const right = {
    ...emptySnapshot(),
    records: {
      "review:cipian-review%3Agaokao:beta": record(
        true,
        "2026-12-06T10:01:00.000Z",
        "desktop"
      ),
    },
  };

  const merged = mergeSnapshots(left, right);

  assert.equal(merged.records["review:cipian-review%3Agaokao:alpha"].value, true);
  assert.equal(merged.records["review:cipian-review%3Agaokao:beta"].value, true);
});

test("uses timestamp then device id for same-record conflicts", () => {
  const older = {
    ...emptySnapshot(),
    records: {
      "reader:vocab-reader%3Abatch-645:setting:viewMode": record(
        "english",
        "2026-12-06T10:00:00.000Z",
        "z-device"
      ),
    },
  };
  const newer = {
    ...emptySnapshot(),
    records: {
      "reader:vocab-reader%3Abatch-645:setting:viewMode": record(
        "bilingual",
        "2026-12-06T10:00:01.000Z",
        "a-device"
      ),
    },
  };
  const tiedLowDevice = {
    ...emptySnapshot(),
    records: {
      "reader:vocab-reader%3Abatch-645:setting:viewMode": record(
        "structure",
        "2026-12-06T10:00:01.000Z",
        "a-device"
      ),
    },
  };
  const tiedHighDevice = {
    ...emptySnapshot(),
    records: {
      "reader:vocab-reader%3Abatch-645:setting:viewMode": record(
        "english",
        "2026-12-06T10:00:01.000Z",
        "b-device"
      ),
    },
  };

  assert.equal(
    mergeSnapshots(older, newer).records[
      "reader:vocab-reader%3Abatch-645:setting:viewMode"
    ].value,
    "bilingual"
  );
  assert.equal(
    mergeSnapshots(tiedLowDevice, tiedHighDevice).records[
      "reader:vocab-reader%3Abatch-645:setting:viewMode"
    ].value,
    "english"
  );
});

test("tombstones keep a deleted record deleted across later stale merges", () => {
  const live = {
    ...emptySnapshot(),
    records: {
      "review:cipian-review%3Agaokao:alpha": record(
        true,
        "2026-12-06T10:00:00.000Z",
        "phone"
      ),
    },
  };
  const deleted = {
    ...emptySnapshot(),
    records: {
      "review:cipian-review%3Agaokao:alpha": {
        deleted: true,
        updatedAt: "2026-12-06T10:01:00.000Z",
        deviceId: "desktop",
      },
    },
  };

  const merged = mergeSnapshots(deleted, live);

  assert.equal(merged.records["review:cipian-review%3Agaokao:alpha"].deleted, true);
  assert.equal(summarizeSnapshot(merged).reviews, 0);
});

test("materializes a merged snapshot into existing local storage keys", () => {
  const storage = seedStorage();
  storage.setItem(
    READER_KEY,
    JSON.stringify({
      marks: [],
      readArticles: [],
      readerFontSize: 18,
      viewMode: "english",
      theme: "light",
      translationPreference: "keep-me",
    })
  );
  const snapshot = {
    ...emptySnapshot(),
    records: {
      "review:cipian-review%3Agaokao:alpha": record(
        true,
        "2026-12-06T10:00:00.000Z"
      ),
      "review:cipian-review%3Agaokao:beta": record(
        true,
        "2026-12-06T10:01:00.000Z"
      ),
      "review:cipian-review%3Acet6:delta": record(
        true,
        "2026-12-06T10:01:00.000Z"
      ),
      "review:cipian-review%3Acet6:gamma": record(
        true,
        "2026-12-06T10:01:00.000Z"
      ),
      "wordbook:gaokao%3Aalpha": record(
        {
          id: "gaokao:alpha",
          word: "alpha",
          categoryId: "gaokao",
          addedAt: "2026-12-01T08:00:00.000Z",
        },
        "2026-12-06T10:00:00.000Z"
      ),
      "progress:opened:2026-12-04-645": record(
        "2026-12-04T09:00:00.000Z",
        "2026-12-06T10:00:00.000Z"
      ),
      "last-pack": record("2026-12-04-645", "2026-12-06T10:00:00.000Z"),
      "reader:vocab-reader%3Abatch-645:mark:mark-2": record(
        {
          id: "mark-2",
          kind: "wavy",
          articleId: "A03",
          text: "signal",
          createdAt: "2026-12-06T10:00:00.000Z",
          segments: [
            { blockId: "A03-P1-S1-en", start: 0, end: 6, text: "signal" },
          ],
        },
        "2026-12-06T10:00:00.000Z"
      ),
      "reader:vocab-reader%3Abatch-645:read:A03": record(
        true,
        "2026-12-06T10:00:00.000Z"
      ),
      "reader:vocab-reader%3Abatch-645:setting:viewMode": record(
        "bilingual",
        "2026-12-06T10:00:00.000Z"
      ),
    },
  };

  const result = applyLogicalState(storage, snapshot, { reviewKeys: REVIEW_KEYS });

  assert.deepEqual(JSON.parse(storage.getItem("cipian-review:gaokao")), [
    "alpha",
    "beta",
  ]);
  assert.deepEqual(JSON.parse(storage.getItem("cipian-review:cet6")), [
    "delta",
    "gamma",
  ]);
  assert.equal(
    JSON.parse(storage.getItem("cipian:wordbook-v1")).entries["gaokao:alpha"].word,
    "alpha"
  );
  assert.equal(
    JSON.parse(storage.getItem("cipian:progress")).opened["2026-12-04-645"],
    "2026-12-04T09:00:00.000Z"
  );
  assert.equal(JSON.parse(storage.getItem("cipian:last-pack")), "2026-12-04-645");
  const reader = JSON.parse(storage.getItem(READER_KEY));
  assert.deepEqual(reader.readArticles, ["A03"]);
  assert.equal(reader.marks.length, 1);
  assert.equal(reader.marks[0].id, "mark-2");
  assert.equal(reader.viewMode, "bilingual");
  assert.equal(reader.translationPreference, "keep-me");
  assert.ok(result.changedKeys.includes("cipian-review:cet6"));
});

test("legacy marks without ids receive stable ids during normalization", () => {
  const storage = new MemoryStorage({
    [READER_KEY]: JSON.stringify({
      marks: [
        {
          kind: "underline",
          articleId: "A04",
          text: "legacy",
          createdAt: "2026-12-06T10:00:00.000Z",
          segments: [
            { blockId: "A04-P1-S1-en", start: 0, end: 6, text: "legacy" },
          ],
        },
      ],
    }),
  });

  const first = readLogicalState(storage);
  const second = readLogicalState(storage);
  const firstKey = Object.keys(first).find((key) => key.includes(":mark:"));

  assert.ok(firstKey);
  assert.ok(second[firstKey]);
  assert.equal(first[firstKey].id, second[firstKey].id);
});

test("encrypts and decrypts the snapshot and fails closed on a wrong passphrase", async () => {
  const snapshot = {
    ...emptySnapshot(),
    records: {
      "review:cipian-review%3Agaokao:alpha": record(
        true,
        "2026-12-06T10:00:00.000Z"
      ),
    },
  };
  const envelope = await encryptSnapshot(snapshot, "correct horse battery staple", {
    iterations: 2_000,
    salt: btoa("1234567890abcdef"),
  });

  const plaintextJson = JSON.stringify(snapshot);
  const serializedEnvelope = JSON.stringify(envelope);
  assert.equal(serializedEnvelope.includes("alpha"), false);
  assert.equal(serializedEnvelope.includes("cipian-review"), false);
  assert.equal(serializedEnvelope.includes(plaintextJson), false);

  const decrypted = await decryptSnapshot(envelope, "correct horse battery staple");
  assert.deepEqual(decrypted.records, snapshot.records);

  await assert.rejects(
    () => decryptSnapshot(envelope, "wrong passphrase"),
    /口令不正确|解密失败/
  );
});

test("GitHub adapter reads content and includes the sha when updating", async () => {
  const calls = [];
  const envelope = { format: "cipian-learning-envelope", schema: 1 };
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, options });
    if (!options.method || options.method === "GET") {
      return new Response(
        JSON.stringify({
          sha: "sha-123",
          content: Buffer.from(JSON.stringify(envelope), "utf8").toString("base64"),
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    return new Response(
      JSON.stringify({ content: { sha: "sha-456" } }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  };
  const store = new GitHubContentsStore({
    repo: "arunguptan/cipian-sync",
    branch: "main",
    filePath: ".cipian/learning-state-v1.json",
    token: "github_pat_test",
    fetchImpl,
  });

  const pulled = await store.get();
  const pushed = await store.put(envelope, pulled.sha);

  assert.deepEqual(pulled.envelope, envelope);
  assert.equal(pushed.sha, "sha-456");
  assert.match(calls[1].options.body, /"sha":"sha-123"/);
  assert.equal(calls[1].options.headers.Authorization, "Bearer github_pat_test");
});

test("GitHub adapter falls back to the blob API for large files", async () => {
  const envelope = { format: "cipian-learning-envelope", schema: 1, payload: "x" };
  const fetchImpl = async (url) => {
    if (url.includes("/contents/")) {
      return new Response(
        JSON.stringify({
          sha: "blob-sha",
          content: "",
          size: 2_000_000,
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    assert.match(url, /\/git\/blobs\/blob-sha$/);
    return new Response(
      JSON.stringify({
        sha: "blob-sha",
        content: Buffer.from(JSON.stringify(envelope), "utf8").toString("base64"),
        encoding: "base64",
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  };
  const store = new GitHubContentsStore({
    repo: "arunguptan/cipian-sync",
    branch: "main",
    filePath: ".cipian/learning-state-v1.json",
    token: "github_pat_test",
    fetchImpl,
  });

  const pulled = await store.get();

  assert.deepEqual(pulled.envelope, envelope);
  assert.equal(pulled.sha, "blob-sha");
});

test("GitHub adapter classifies conflicts and authorization failures", async () => {
  const conflictStore = new GitHubContentsStore({
    repo: "arunguptan/cipian-sync",
    branch: "main",
    filePath: ".cipian/learning-state-v1.json",
    token: "github_pat_test",
    fetchImpl: async () =>
      new Response(JSON.stringify({ message: "sha does not match" }), { status: 409 }),
  });
  const authStore = new GitHubContentsStore({
    repo: "arunguptan/cipian-sync",
    branch: "main",
    filePath: ".cipian/learning-state-v1.json",
    token: "github_pat_test",
    fetchImpl: async () =>
      new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 }),
  });

  await assert.rejects(
    () => conflictStore.put(emptySnapshot(), "stale-sha"),
    (error) => error.code === "conflict" && error.status === 409
  );
  await assert.rejects(
    () => authStore.get(),
    (error) => error.code === "auth" && error.status === 401
  );
});
