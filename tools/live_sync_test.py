from __future__ import annotations

import argparse
import json
import os
import uuid
from pathlib import Path

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_URL = "http://127.0.0.1:4173/"
DEFAULT_REPO = "arunguptan/cipian-sync"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default=DEFAULT_URL)
    parser.add_argument("--repo", default=DEFAULT_REPO)
    args = parser.parse_args()
    token = os.environ.get("GITHUB_TOKEN", "").strip()
    if not token:
        raise SystemExit("GITHUB_TOKEN is required")
    base_url = args.url.rstrip("/") + "/"
    file_path = f".cipian/test-learning-state-{uuid.uuid4().hex}.json"
    marker = f"cipian-live-sync-probe-{uuid.uuid4().hex}"

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 800, "height": 700})
        page.goto(base_url, wait_until="domcontentloaded")
        result = page.evaluate(
            """async ({ token, repo, filePath, marker }) => {
              const api = `https://api.github.com/repos/${repo}/contents/${filePath
                .split('/')
                .map(encodeURIComponent)
                .join('/')}`;
              const headers = {
                Accept: 'application/vnd.github+json',
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
                'X-GitHub-Api-Version': '2022-11-28'
              };
              const encode = (text) => {
                const bytes = new TextEncoder().encode(text);
                let binary = '';
                for (const byte of bytes) binary += String.fromCharCode(byte);
                return btoa(binary);
              };
              const decode = (text) => {
                const binary = atob(String(text || '').replace(/\\s+/g, ''));
                const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
                return new TextDecoder().decode(bytes);
              };

              let sha = '';
              const statuses = {};
              try {
                const initial = await fetch(`${api}?ref=main`, { headers });
                statuses.initial = initial.status;
                const put = await fetch(api, {
                  method: 'PUT',
                  headers,
                  body: JSON.stringify({
                    message: 'test(sync): verify private encrypted snapshot path',
                    content: encode(JSON.stringify({ probe: marker })),
                    branch: 'main'
                  })
                });
                statuses.put = put.status;
                const putPayload = await put.json();
                sha = putPayload.content?.sha || '';

                const pulled = await fetch(`${api}?ref=main`, { headers });
                statuses.get = pulled.status;
                const pulledPayload = await pulled.json();
                const body = JSON.parse(decode(pulledPayload.content || ''));
                return {
                  statuses,
                  shaPresent: Boolean(pulledPayload.sha),
                  roundTrip: body.probe === marker,
                  cors: pulled.headers.get('access-control-allow-origin') || ''
                };
              } finally {
                if (sha) {
                  const deleted = await fetch(api, {
                    method: 'DELETE',
                    headers,
                    body: JSON.stringify({
                      message: 'test(sync): remove disposable snapshot probe',
                      sha,
                      branch: 'main'
                    })
                  });
                  statuses.delete = deleted.status;
                }
              }
            }""",
            {
                "token": token,
                "repo": args.repo,
                "filePath": file_path,
                "marker": marker,
            },
        )
        browser.close()

    passed = (
        result["statuses"].get("initial") == 404
        and result["statuses"].get("put") in (200, 201)
        and result["statuses"].get("get") == 200
        and result["shaPresent"]
        and result["roundTrip"]
        and result["statuses"].get("delete") in (200, 204)
    )
    print(
        json.dumps(
            {
                "status": "PASS" if passed else "FAIL",
                "repo": args.repo,
                "disposableFile": file_path,
                "result": result,
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
