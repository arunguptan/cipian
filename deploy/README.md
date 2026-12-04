# Deployment layouts

## PWA-only repository

The active workflow at `.github/workflows/pages.yml` deploys this directory to
GitHub Pages. It never exposes `tools/`, `pipeline/`, screenshots, or build
sources because `tools/build-site.mjs` stages only the public PWA and content.

## Source + generator repository

`github-source/` contains workflows for a repository whose root contains both
`_daily_reading/` and `词篇/`.

Copy its `.github/` directory to the repository root when creating the full
source repository. The daily workflow:

1. accepts a committed word file through `workflow_dispatch`;
2. installs spaCy, Chromium, and Codex CLI on the server;
3. runs the existing `_daily_reading` generator through
   `词篇/tools/pipeline.mjs`;
4. records success or failure under `词篇/pipeline/jobs/`;
5. ingests the published pack, verifies SHA-256, and deploys the PWA.

The OpenAI credential must be stored as the repository secret
`OPENAI_API_KEY`. It is never written into the PWA or any browser asset.
