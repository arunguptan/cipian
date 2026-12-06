# Changelog

## 0.7.0 - 2026-12-06

- Add optional encrypted cross-device learning-state sync through the private
  `arunguptan/cipian-sync` repository.
- Sync vocabulary-review marks, wordbook entries, reader marks, read articles,
  progress and reader preferences with record-level last-write-wins merge and
  deletion tombstones.
- Add PBKDF2-SHA-256 + AES-256-GCM snapshot encryption, IndexedDB metadata,
  reject-on-wrong-passphrase behavior, conflict retry and offline recovery.
- Add the Settings sync card, reader sync bridge, release assets, unit tests,
  two-browser Playwright smoke coverage and a disposable GitHub API live test.
- Prevent a first sync from resurrecting a remotely deleted seeded word.
- Keep remote changes from being misclassified as new local edits after they are
  materialized into `localStorage`.
