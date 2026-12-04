# Daily pipeline

The pipeline is an orchestration layer, not a second article generator. It
freezes the uploaded word file, invokes the existing `_daily_reading` system
through Codex, then publishes and ingests the resulting pack.

## Local command

From `E:\Learning\English\词篇`:

```powershell
node tools\pipeline.mjs submit `
  --words "E:\path\to\words.tsv" `
  --date 2026-12-04
```

The wrapper:

1. creates `pipeline/jobs/<job-id>/` and records the source SHA-256;
2. invokes the existing generator with
   `pipeline/prompts/generate-pack.md`;
3. requires a `PASS` validation report;
4. publishes the study pack through `publish_study_pack.py`;
5. runs `tools/ingest-pack.mjs`;
6. runs `tools/verify.mjs`;
7. writes `job.json` and `status.json`.

A failure is also persisted with its failed stage and error. It never prints
`PASS` after a failed gate.

## Status

```powershell
node tools\pipeline.mjs status --job <job-id>
```

## Existing pack only

If the article pack was already generated, skip the Codex generation stage:

```powershell
node tools\pipeline.mjs submit `
  --words "E:\path\to\words.tsv" `
  --date 2026-12-04 `
  --pack "E:\Learning\English\00_学习包_20261204_320词"
```

## GitHub Actions

The template is in
`deploy/github-source/.github/workflows/daily-pack.yml`. It is intended for a
repository whose root contains both `_daily_reading/` and `词篇/`.

Required repository secret:

- `OPENAI_API_KEY`

The secret is available only to the runner. It is never copied into `词篇/`,
`content/`, browser storage, or generated HTML.
