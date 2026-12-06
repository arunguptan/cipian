from __future__ import annotations

import argparse
import base64
import json
from pathlib import Path
from typing import Any

from playwright.sync_api import BrowserContext, Page, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
SHOTS = ROOT / "screenshots"
DEFAULT_URL = "http://127.0.0.1:4173/"
TOKEN = "github_pat_smoke_sync_test_only_000000"
PASSPHRASE = "smoke shared sync passphrase"
READER_KEY = "vocab-reader:sync-smoke"


def cet6_storage_key() -> str:
    catalog = json.loads(
        (ROOT / "vocab" / "catalog.json").read_text(encoding="utf-8-sig")
    )
    category = next(
        item for item in catalog["categories"] if item["id"] == "cet6"
    )
    return str(category["storageKey"])


REVIEW_KEY = cet6_storage_key()


class FakeGitHubRemote:
    def __init__(self) -> None:
        self.payload: str | None = None
        self.sha = ""
        self.put_calls = 0
        self.get_calls = 0
        self.offline = False

    def handle(self, route) -> None:
        request = route.request
        if request.method == "OPTIONS":
            route.fulfill(
                status=204,
                headers={
                    "access-control-allow-origin": "*",
                    "access-control-allow-methods": "GET,PUT,DELETE,OPTIONS",
                    "access-control-allow-headers": (
                        "authorization,content-type,x-github-api-version"
                    ),
                },
            )
            return

        headers = {
            "access-control-allow-origin": "*",
            "content-type": "application/json",
        }
        if self.offline:
            route.fulfill(
                status=503,
                headers=headers,
                body=json.dumps({"message": "temporary offline"}),
            )
            return

        if request.method == "GET":
            self.get_calls += 1
            if self.payload is None:
                route.fulfill(
                    status=404,
                    headers=headers,
                    body=json.dumps({"message": "Not Found"}),
                )
                return
            route.fulfill(
                status=200,
                headers=headers,
                body=json.dumps(
                    {
                        "sha": self.sha,
                        "content": base64.b64encode(
                            self.payload.encode("utf-8")
                        ).decode("ascii"),
                        "encoding": "base64",
                    }
                ),
            )
            return

        if request.method == "PUT":
            body = json.loads(request.post_data or "{}")
            expected_sha = str(body.get("sha") or "")
            if expected_sha != self.sha and self.payload is not None:
                route.fulfill(
                    status=409,
                    headers=headers,
                    body=json.dumps({"message": "sha mismatch"}),
                )
                return
            if self.payload is None and expected_sha:
                route.fulfill(
                    status=409,
                    headers=headers,
                    body=json.dumps({"message": "sha mismatch"}),
                )
                return
            self.put_calls += 1
            self.payload = base64.b64decode(body["content"]).decode("utf-8")
            self.sha = f"sha-{self.put_calls}"
            route.fulfill(
                status=200,
                headers=headers,
                body=json.dumps(
                    {
                        "content": {"sha": self.sha},
                        "commit": {"sha": f"commit-{self.put_calls}"},
                    }
                ),
            )
            return

        route.fulfill(
            status=405,
            headers=headers,
            body=json.dumps({"message": "method not allowed"}),
        )


def install_routes(context: BrowserContext, remote: FakeGitHubRemote) -> None:
    context.route("https://api.github.com/**", remote.handle)


def wait_for_app(page: Page) -> None:
    page.wait_for_function(
        "() => document.querySelector('#heroTitle')?.textContent.includes('Who Should Pay')",
        timeout=8000,
    )


def open_settings(page: Page) -> None:
    page.locator('.nav-item[data-view-target="settings"]').click()
    page.wait_for_function(
        "() => !document.querySelector('[data-view=\"settings\"]')?.hidden",
        timeout=3000,
    )


def connect(page: Page, passphrase: str = PASSPHRASE) -> None:
    open_settings(page)
    page.wait_for_selector("#syncSetupForm:not([hidden])", timeout=5000)
    panel_state = page.evaluate(
        """() => {
          const panel = document.querySelector('#syncConnectedPanel');
          const form = document.querySelector('#syncSetupForm');
          return {
            panelHidden: panel?.hidden,
            panelDisplay: panel ? getComputedStyle(panel).display : '',
            formHidden: form?.hidden,
            overflow: document.documentElement.scrollWidth - innerWidth
          };
        }"""
    )
    assert panel_state["panelHidden"] is True, panel_state
    assert panel_state["panelDisplay"] == "none", panel_state
    assert panel_state["formHidden"] is False, panel_state
    assert panel_state["overflow"] <= 0, panel_state

    page.fill("#syncTokenInput", TOKEN)
    page.fill("#syncPassphraseInput", passphrase)
    page.click("#connectSyncButton")
    page.wait_for_function(
        """() => {
          const state = window.cipianLearningSync?.getStatus();
          return state?.state === 'synced'
            || state?.state === 'error'
            || state?.state === 'needs_credentials'
            || document.querySelector('#syncFeedback')?.classList.contains('is-error');
        }""",
        timeout=20000,
    )


def sync_now(page: Page) -> dict[str, Any]:
    return page.evaluate(
        """async () => {
          return await window.cipianLearningSync.syncNow({
            force: true,
            reason: 'smoke'
          });
        }"""
    )


def wordbook_state(page: Page) -> dict[str, Any]:
    return page.evaluate(
        """({ reviewKey }) => {
          const data = JSON.parse(localStorage.getItem('cipian:wordbook-v1') || '{}');
          const entries = data.entries || {};
          return {
            count: Object.keys(entries).length,
            hemisphere: entries['cet6:hemisphere'] || null,
            review: JSON.parse(localStorage.getItem(reviewKey) || '[]'),
            overflow: document.documentElement.scrollWidth - innerWidth
          };
        }""",
        {"reviewKey": REVIEW_KEY},
    )


def add_cet6_hemisphere(page: Page, base_url: str) -> None:
    page.goto(f"{base_url}#vocab/cet6", wait_until="networkidle")
    frame = page.frame_locator("#vocabReviewFrame")
    word = frame.locator('.word[data-key="hemisphere"]')
    word.wait_for(timeout=10000)
    assert word.get_attribute("aria-pressed") == "false"
    word.click()
    page.wait_for_function(
        """({ reviewKey }) => {
          const words = JSON.parse(localStorage.getItem(reviewKey) || '[]');
          return words.includes('hemisphere');
        }""",
        arg={"reviewKey": REVIEW_KEY},
        timeout=5000,
    )
    page.click("#vocabBackButton")
    page.locator('.vocab-switch[data-vocab-section="wordbook"]').click()
    page.wait_for_function(
        "() => document.querySelector('#wordbookTabCount')?.textContent === '856'",
        timeout=5000,
    )


def remove_hemisphere(page: Page, base_url: str) -> None:
    page.goto(f"{base_url}#vocab/wordbook", wait_until="networkidle")
    page.fill("#wordbookSearch", "hemisphere")
    page.wait_for_selector(".wordbook-word", timeout=5000)
    page.locator(".wordbook-word").click()
    page.wait_for_selector("#wordbookDetail:not([hidden])", timeout=5000)
    page.click("#removeWordButton")
    page.wait_for_function(
        """() => {
          const data = JSON.parse(localStorage.getItem('cipian:wordbook-v1') || '{}');
          const entries = data.entries || {};
          return !entries['cet6:hemisphere'];
        }""",
        timeout=5000,
    )
    status = sync_now(page)
    assert status["state"] == "synced", status


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default=DEFAULT_URL)
    parser.add_argument(
        "--report",
        default=str(ROOT / "smoke_report_sync_browser.json"),
    )
    args = parser.parse_args()
    base_url = args.url.rstrip("/") + "/"
    report_path = Path(args.report).resolve()
    SHOTS.mkdir(exist_ok=True)
    failures: list[str] = []
    remote = FakeGitHubRemote()
    report: dict[str, Any] = {}

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        phone_context = browser.new_context(viewport={"width": 390, "height": 844})
        desktop_context = browser.new_context(viewport={"width": 1280, "height": 900})
        verify_context = browser.new_context(viewport={"width": 390, "height": 844})
        wrong_context = browser.new_context(viewport={"width": 390, "height": 844})
        for context in (
            phone_context,
            desktop_context,
            verify_context,
            wrong_context,
        ):
            install_routes(context, remote)

        phone = phone_context.new_page()
        desktop = desktop_context.new_page()
        verifier = verify_context.new_page()
        wrong = wrong_context.new_page()
        page_errors: list[str] = []
        for page in (phone, desktop, verifier, wrong):
            page.on(
                "pageerror",
                lambda error, source=page: page_errors.append(
                    f"{source.url}: {error}"
                ),
            )

        try:
            phone.goto(base_url, wait_until="networkidle")
            wait_for_app(phone)
            connect(phone)
            first_status = phone.evaluate(
                "() => window.cipianLearningSync.getStatus()"
            )
            if first_status["state"] != "synced":
                failures.append(f"phone first sync={first_status}")
            add_cet6_hemisphere(phone, base_url)
            phone_state = wordbook_state(phone)
            if phone_state["count"] != 856 or not phone_state["hemisphere"]:
                failures.append(f"phone wordbook={phone_state}")
            phone_status = sync_now(phone)
            if phone_status["state"] != "synced":
                failures.append(f"phone second sync={phone_status}")
            phone.screenshot(path=str(SHOTS / "sync_phone_settings.png"))

            desktop.goto(base_url, wait_until="networkidle")
            wait_for_app(desktop)
            connect(desktop)
            desktop.wait_for_function(
                """() => {
                  const data = JSON.parse(localStorage.getItem('cipian:wordbook-v1') || '{}');
                  return Boolean((data.entries || {})['cet6:hemisphere']);
                }""",
                timeout=10000,
            )
            desktop_state = wordbook_state(desktop)
            if desktop_state["count"] != 856 or not desktop_state["hemisphere"]:
                failures.append(f"desktop pulled wordbook={desktop_state}")
            desktop.screenshot(path=str(SHOTS / "sync_desktop_settings.png"))

            remove_hemisphere(desktop, base_url)
            desktop_state = wordbook_state(desktop)
            if desktop_state["hemisphere"]:
                failures.append(f"desktop delete did not stick={desktop_state}")

            phone.goto(f"{base_url}#vocab/wordbook", wait_until="networkidle")
            phone_status = sync_now(phone)
            if phone_status["state"] != "synced":
                failures.append(f"phone pull after delete={phone_status}")
            phone_state = wordbook_state(phone)
            if phone_state["hemisphere"]:
                failures.append(f"phone resurrected deleted word={phone_state}")

            verifier.goto(base_url, wait_until="networkidle")
            wait_for_app(verifier)
            connect(verifier)
            remote.offline = True
            verifier.evaluate(
                """({ key }) => {
                  localStorage.setItem(key, JSON.stringify({
                    marks: [{
                      id: 'mark-sync-1',
                      kind: 'marker',
                      articleId: 'A01',
                      text: 'smoke',
                      createdAt: '2026-12-06T15:00:00.000Z',
                      segments: [{
                        blockId: 'A01-P1-S1-en',
                        start: 0,
                        end: 5,
                        text: 'smoke'
                      }]
                    }],
                    readArticles: ['A01'],
                    readerFontSize: 19,
                    viewMode: 'bilingual',
                    sidebarCollapsed: false,
                    theme: 'light'
                  }));
                }""",
                {"key": READER_KEY},
            )
            offline_status = sync_now(verifier)
            if offline_status["state"] != "offline":
                failures.append(f"offline status={offline_status}")
            offline_local = verifier.evaluate(
                """({ key }) => {
                  const value = JSON.parse(localStorage.getItem(key) || '{}');
                  return {
                    marks: value.marks?.length || 0,
                    readArticles: value.readArticles || []
                  };
                }""",
                {"key": READER_KEY},
            )
            if offline_local["marks"] != 1 or "A01" not in offline_local["readArticles"]:
                failures.append(f"offline local data={offline_local}")
            remote.offline = False
            recovery_status = sync_now(verifier)
            if recovery_status["state"] != "synced":
                failures.append(f"offline recovery={recovery_status}")
            phone_status = sync_now(phone)
            phone_mark = phone.evaluate(
                """({ key }) => {
                  const value = JSON.parse(localStorage.getItem(key) || '{}');
                  return {
                    marks: value.marks?.length || 0,
                    readArticles: value.readArticles || []
                  };
                }""",
                {"key": READER_KEY},
            )
            if phone_status["state"] != "synced" or phone_mark["marks"] != 1:
                failures.append(
                    f"reader mark did not cross devices={phone_status} {phone_mark}"
                )

            remote_before_wrong = remote.put_calls
            wrong.goto(base_url, wait_until="networkidle")
            wait_for_app(wrong)
            connect(wrong, "definitely wrong passphrase")
            wrong_state = wrong.evaluate(
                "() => window.cipianLearningSync.getStatus()"
            )
            wrong_feedback = wrong.locator("#syncFeedback").inner_text()
            if wrong_state["state"] not in ("error", "unconfigured"):
                failures.append(f"wrong passphrase state={wrong_state}")
            if "口令" not in wrong_feedback:
                failures.append(f"wrong passphrase feedback={wrong_feedback}")
            if remote.put_calls != remote_before_wrong:
                failures.append(
                    f"wrong passphrase uploaded={remote.put_calls - remote_before_wrong}"
                )

            if page_errors:
                failures.append(f"page errors={page_errors}")

            report = {
                "status": "PASS" if not failures else "FAIL",
                "failures": failures,
                "remote": {
                    "getCalls": remote.get_calls,
                    "putCalls": remote.put_calls,
                    "sha": remote.sha,
                },
                "phone": phone_state,
                "desktop": desktop_state,
                "offline": {
                    "status": offline_status["state"],
                    "local": offline_local,
                    "recovery": recovery_status["state"],
                    "phoneMark": phone_mark,
                },
                "wrongPassphrase": {
                    "state": wrong_state["state"],
                    "feedback": wrong_feedback,
                    "putCalls": remote.put_calls - remote_before_wrong,
                },
            }
        finally:
            report_path.write_text(
                json.dumps(report, ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )
            browser.close()

    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if report.get("status") == "PASS" else 1


if __name__ == "__main__":
    raise SystemExit(main())
