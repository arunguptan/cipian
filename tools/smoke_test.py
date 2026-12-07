from __future__ import annotations

import argparse
import csv
import json
import re
import time
from pathlib import Path

from playwright.sync_api import TimeoutError as PlaywrightTimeoutError
from playwright.sync_api import sync_playwright

from reading_smoke_test import run_reading_journey


ROOT = Path(__file__).resolve().parents[1]
SHOTS = ROOT / "screenshots"
DEFAULT_URL = "http://127.0.0.1:4173/"
ERROR_CODE_PATTERN = re.compile(r"net::ERR_[A-Z0-9_]+")


def error_code(text: str) -> str:
    match = ERROR_CODE_PATTERN.search(text or "")
    return match.group(0) if match else ""


def wordbook_report(value: dict) -> dict:
    summary = dict(value)
    words = summary.pop("words", [])
    summary["wordCount"] = len(words)
    summary["sampleWords"] = words[:8]
    return summary


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default=DEFAULT_URL)
    parser.add_argument("--report", default=str(ROOT / "smoke_report.json"))
    parser.add_argument("--screenshot-prefix", default="mobile")
    parser.add_argument("--reading-pack-mode", default="synthetic")
    parser.add_argument("--reading-paper-count", type=int, default=1)
    parser.add_argument("--reading-expected-date", default="2024.12")
    parser.add_argument("--reading-expected-exam", default="2024 年 12 月")
    parser.add_argument("--reading-expected-quality", default="干净文本")
    parser.add_argument(
        "--reading-part-types",
        default="writing,reading_cloze,reading_matching,reading_choice,translation",
    )
    parser.add_argument(
        "--reading-body-text",
        default="The quiet discipline of reading",
    )
    args = parser.parse_args()
    url = args.url.rstrip("/") + "/"
    screenshot_prefix = args.screenshot_prefix.strip() or "mobile"
    report_path = Path(args.report).resolve()

    SHOTS.mkdir(exist_ok=True)
    failures: list[str] = []
    console_errors: list[dict[str, str]] = []
    page_errors: list[str] = []
    request_failures: list[dict[str, str]] = []
    fault_window = {
        "active": False,
        "label": "",
        "id": 0,
        "next_id": 0,
        "recent_id": 0,
        "recent_label": "",
        "recent_until": 0.0,
    }
    expected_failed_requests: dict[tuple[int, str], int] = {}

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 390, "height": 844})

        def current_fault_window() -> tuple[int, str]:
            if fault_window["active"]:
                return int(fault_window["id"]), str(fault_window["label"])
            if time.monotonic() < float(fault_window["recent_until"]):
                return int(fault_window["recent_id"]), str(
                    fault_window["recent_label"]
                )
            return 0, ""

        def remember_console(message) -> None:
            if message.type != "error":
                return
            location = message.location or {}
            window_id, window_label = current_fault_window()
            console_errors.append(
                {
                    "text": message.text,
                    "url": str(location.get("url", "")),
                    "line": str(location.get("lineNumber", "")),
                    "faultWindow": window_label,
                    "windowId": str(window_id),
                }
            )

        def remember_request_failure(request) -> None:
            failure = request.failure or ""
            code = error_code(failure)
            window_id, window_label = current_fault_window()
            request_failures.append(
                {
                    "url": request.url,
                    "failure": failure,
                    "code": code,
                    "faultWindow": window_label,
                    "windowId": str(window_id),
                }
            )
            if window_id:
                key = (window_id, request.url)
                expected_failed_requests[key] = (
                    expected_failed_requests.get(key, 0) + 1
                )

        def enter_fault_window(label: str) -> None:
            fault_window["next_id"] += 1
            fault_window["id"] = fault_window["next_id"]
            fault_window["label"] = label
            fault_window["active"] = True
            fault_window["recent_until"] = 0.0
            page.context.set_offline(True)

        def leave_fault_window() -> None:
            # Let queued requestfailed/console events drain while the window is
            # still attributed to the deliberate offline fault.
            page.wait_for_timeout(300)
            page.context.set_offline(False)
            page.wait_for_timeout(100)
            fault_window["recent_id"] = fault_window["id"]
            fault_window["recent_label"] = fault_window["label"]
            fault_window["recent_until"] = time.monotonic() + 2.0
            fault_window["active"] = False
            fault_window["label"] = ""

        page.on("console", remember_console)
        page.on("requestfailed", remember_request_failure)
        page.on("pageerror", lambda error: page_errors.append(str(error)))
        page.goto(url, wait_until="networkidle")
        page.wait_for_function(
            "() => document.querySelector('#heroTitle')?.textContent.includes('Who Should Pay')",
            timeout=5000,
        )
        content_ready_ms = page.evaluate(
            """() => performance.now()"""
        )
        if content_ready_ms > 5000:
            failures.append(f"first content load too slow={content_ready_ms:.0f}ms")

        state = page.evaluate(
            """() => ({
              title: document.querySelector('#heroTitle')?.textContent || '',
              words: document.querySelector('#metricWords')?.textContent || '',
              articles: document.querySelector('#metricArticles')?.textContent || '',
              sentences: document.querySelector('#metricSentences')?.textContent || '',
              chips: [...document.querySelectorAll('#wordCloud .word-chip')].map(n => n.textContent.trim()),
              startHref: document.querySelector('#startReading')?.getAttribute('href') || '',
              manifestCount: window.__cipian_test_manifest_count || null,
              nav: [...document.querySelectorAll('.nav-item')].map(n => n.textContent.trim())
            })"""
        )
        if "Who Should Pay" not in state["title"]:
            failures.append("today title missing")
        if state["words"] != "645":
            failures.append(f"word count={state['words']}")
        if state["articles"] != "23":
            failures.append(f"article count={state['articles']}")
        if state["sentences"] != "123":
            failures.append(f"sentence count={state['sentences']}")
        if len(state["chips"]) < 8:
            failures.append("word chips missing")
        if "/content/2026-12-04-645/reader.html" not in state["startHref"]:
            failures.append(f"reader href={state['startHref']}")
        if state["nav"] != ["今天", "词库", "文库", "设置"]:
            failures.append(f"bottom navigation={state['nav']}")
        home_typography = page.evaluate(
            """() => {
              const heading = document.querySelector('#todayHeading');
              const style = getComputedStyle(heading);
              const rect = heading.getBoundingClientRect();
              return {
                fontSize: parseFloat(style.fontSize),
                height: rect.height,
                viewportHeight: window.innerHeight
              };
            }"""
        )
        if home_typography["fontSize"] > 40:
            failures.append(f"home heading font too large={home_typography}")
        if home_typography["height"] > home_typography["viewportHeight"] * 0.25:
            failures.append(f"home heading takes too much viewport={home_typography}")

        manifest = page.evaluate(
            """async () => {
              const response = await fetch('./manifest.webmanifest', { cache: 'no-store' });
              const data = await response.json();
              return {
                name: data.name,
                display: data.display,
                startUrl: data.start_url,
                scope: data.scope,
                icons: (data.icons || []).map(icon => ({
                  src: icon.src,
                  sizes: icon.sizes,
                  type: icon.type
                }))
              };
            }"""
        )
        if manifest["name"] != "词篇" or manifest["display"] != "standalone":
            failures.append(f"pwa manifest={manifest}")
        if not any(icon["sizes"] == "192x192" for icon in manifest["icons"]):
            failures.append("pwa 192 icon missing")
        if not any(icon["sizes"] == "512x512" for icon in manifest["icons"]):
            failures.append("pwa 512 icon missing")

        today_shot = SHOTS / f"{screenshot_prefix}_today.png"
        library_shot = SHOTS / f"{screenshot_prefix}_library.png"
        vocab_shot = SHOTS / f"{screenshot_prefix}_vocab.png"
        vocab_detail_shot = SHOTS / f"{screenshot_prefix}_vocab_detail.png"
        wordbook_shot = SHOTS / f"{screenshot_prefix}_wordbook.png"
        word_detail_shot = SHOTS / f"{screenshot_prefix}_word_detail.png"
        settings_shot = SHOTS / f"{screenshot_prefix}_settings.png"
        reader_shot = SHOTS / f"{screenshot_prefix}_reader.png"

        page.screenshot(path=str(today_shot), full_page=False)

        page.locator('.nav-item[data-view-target="library"]').click()
        page.wait_for_timeout(180)
        library = page.evaluate(
            """() => ({
              visible: !document.querySelector('[data-view="library"]').hidden,
              count: document.querySelectorAll('#allPacks .pack-card').length,
              label: document.querySelector('#libraryCount')?.textContent || ''
            })"""
        )
        if not library["visible"] or library["count"] != 1:
            failures.append(f"library state={library}")
        page.screenshot(path=str(library_shot), full_page=False)

        page.locator('.nav-item[data-view-target="vocab"]').click()
        page.wait_for_timeout(120)
        vocab = page.evaluate(
            """() => ({
              visible: !document.querySelector('[data-view="vocab"]').hidden,
              hash: location.hash,
              tabs: [...document.querySelectorAll('.vocab-switch[data-vocab-section]')].map(tab => ({
                id: tab.dataset.vocabSection || '',
                label: tab.textContent.trim(),
                active: tab.getAttribute('aria-selected') === 'true'
              })),
              reviewVisible: !document.querySelector('#vocabReviewSection')?.hidden,
              wordbookHidden: document.querySelector('#vocabWordbookSection')?.hidden,
              cards: [...document.querySelectorAll('.vocab-card')].map(card => ({
                title: card.querySelector('h2')?.textContent || '',
                href: card.href,
                target: card.getAttribute('target') || '',
                vocabTarget: card.dataset.vocabTarget || '',
                text: card.textContent.trim()
              }))
            })"""
        )
        if not vocab["visible"] or vocab["hash"] != "#vocab":
            failures.append(f"vocab view={vocab}")
        if [tab["id"] for tab in vocab["tabs"]] != ["review", "wordbook"]:
            failures.append(f"vocab tabs={vocab['tabs']}")
        if len(vocab["tabs"]) == 2 and (
            not vocab["tabs"][0]["active"] or vocab["tabs"][1]["active"]
        ):
            failures.append(f"vocab default tab={vocab['tabs']}")
        if not vocab["reviewVisible"] or not vocab["wordbookHidden"]:
            failures.append(f"vocab default sections={vocab}")
        expected_vocab_cards = [
            ("中考基础摸底", "zhongkao"),
            ("高考增量摸底", "gaokao"),
            ("四级增量摸底", "cet4"),
            ("六级增量摸底", "cet6"),
        ]
        if [card["title"] for card in vocab["cards"]] != [
            title for title, _ in expected_vocab_cards
        ]:
            failures.append(f"vocab cards={vocab['cards']}")
        if any(
            card["target"] or card["vocabTarget"] != vocab_id
            for card, (_, vocab_id) in zip(vocab["cards"], expected_vocab_cards)
        ):
            failures.append(f"vocab links={vocab['cards']}")
        expected_vocab_urls = [
            f"{url}vocab/{vocab_id}/index.html"
            for _, vocab_id in expected_vocab_cards
        ]
        if [card["href"] for card in vocab["cards"]] != expected_vocab_urls:
            failures.append(
                f"vocab hrefs={[card['href'] for card in vocab['cards']]}"
            )
        if (
            len(vocab["cards"]) != 4
            or "1541" not in vocab["cards"][0]["text"]
            or "1092" not in vocab["cards"][3]["text"]
            or "6830" not in vocab["cards"][3]["text"]
        ):
            failures.append(f"vocab CET6 card={vocab['cards']}")
        if any(
            stale in page.content()
            for stale in ("2675", "2858", "中考未见于四级")
        ):
            failures.append("stale vocabulary review entry remains")
        page.screenshot(path=str(vocab_shot), full_page=False)

        page.locator('.vocab-switch[data-vocab-section="wordbook"]').click()
        page.wait_for_function(
            "() => location.hash === '#vocab/wordbook'",
            timeout=5000,
        )
        page.wait_for_function(
            "() => document.querySelector('#wordbookTotal')?.textContent === '855 词'",
            timeout=5000,
        )
        seeded_wordbook = page.evaluate(
            """() => ({
              hash: location.hash,
              active: document.querySelector('.vocab-switch[data-vocab-section="wordbook"]')
                ?.getAttribute('aria-selected'),
              reviewHidden: document.querySelector('#vocabReviewSection')?.hidden,
              wordbookVisible: !document.querySelector('#vocabWordbookSection')?.hidden,
              total: document.querySelector('#wordbookTotal')?.textContent || '',
              badge: document.querySelector('#wordbookTabCount')?.textContent || '',
              words: [...document.querySelectorAll('.wordbook-word strong')].map(n => n.textContent),
              seedId: localStorage.getItem('cipian:personal-seed-v1')
            })"""
        )
        if (
            seeded_wordbook["hash"] != "#vocab/wordbook"
            or seeded_wordbook["active"] != "true"
            or not seeded_wordbook["reviewHidden"]
            or not seeded_wordbook["wordbookVisible"]
            or seeded_wordbook["total"] != "855 词"
            or seeded_wordbook["badge"] != "855"
            or len(seeded_wordbook["words"]) != 855
            or "abrupt" not in seeded_wordbook["words"]
            or "zipper" not in seeded_wordbook["words"]
            or seeded_wordbook["seedId"]
            != "kongzero-gaokao-uncertain-2026-12-04-v1"
        ):
            failures.append(f"seeded wordbook={seeded_wordbook}")

        page.locator('.vocab-switch[data-vocab-section="review"]').click()
        page.wait_for_function(
            "() => location.hash === '#vocab'",
            timeout=5000,
        )

        page.locator('.vocab-card[data-vocab-target="zhongkao"]').click()
        page.wait_for_function(
            "() => location.hash === '#vocab/zhongkao'",
            timeout=5000,
        )
        frame = page.frame_locator("#vocabReviewFrame")
        frame.locator(".word").first.wait_for(timeout=10000)
        vocab_detail = page.evaluate(
            """() => {
              const frame = document.querySelector('#vocabReviewFrame');
              return {
                hash: location.hash,
                hubHidden: document.querySelector('#vocabReviewSection')?.hidden,
                paneVisible: !document.querySelector('#vocabReviewPane')?.hidden,
                title: document.querySelector('#vocabReviewTitle')?.textContent || '',
                framePath: new URL(frame.src).pathname,
                frameEmbed: new URL(frame.src).searchParams.get('embed'),
                frameWidth: frame.getBoundingClientRect().width,
                mainWidth: document.querySelector('main').getBoundingClientRect().width,
                activeNav: document.querySelector('.nav-item.is-active span')?.textContent || '',
                navVisible: getComputedStyle(document.querySelector('.bottom-nav')).display !== 'none',
                overflow: document.documentElement.scrollWidth - window.innerWidth
              };
            }"""
        )
        frame_state = frame.locator("html").evaluate(
            "(node) => ({ embedded: node.classList.contains('is-embedded'), "
            "backDisplay: getComputedStyle(node.querySelector('.back-home')).display, "
            "words: node.querySelectorAll('.word').length })"
        )
        if (
            vocab_detail["hash"] != "#vocab/zhongkao"
            or not vocab_detail["hubHidden"]
            or not vocab_detail["paneVisible"]
            or vocab_detail["title"] != "中考基础摸底"
            or not vocab_detail["framePath"].endswith(
                "/vocab/zhongkao/index.html"
            )
            or vocab_detail["frameEmbed"] != "1"
            or vocab_detail["activeNav"] != "词库"
            or not vocab_detail["navVisible"]
            or vocab_detail["overflow"] > 1
        ):
            failures.append(f"vocab detail={vocab_detail}")
        if vocab_detail["frameWidth"] > vocab_detail["mainWidth"] + 1:
            failures.append(f"vocab frame overflow={vocab_detail}")
        if (
            not frame_state["embedded"]
            or frame_state["backDisplay"] != "none"
            or frame_state["words"] != 1541
        ):
            failures.append(f"vocab embedded page={frame_state}")
        word_buttons = frame.locator(".word")
        marked_words = [
            word_buttons.nth(index).text_content().strip()
            for index in range(2)
        ]
        word_buttons.nth(0).click()
        word_buttons.nth(1).click()
        page.wait_for_timeout(150)
        page.screenshot(path=str(vocab_detail_shot), full_page=False)

        page.locator('.vocab-switch[data-vocab-section="wordbook"]').click()
        page.wait_for_function(
            "() => location.hash === '#vocab/wordbook'",
            timeout=5000,
        )
        page.wait_for_function(
            "() => document.querySelector('#wordbookTotal')?.textContent === '857 词'",
            timeout=5000,
        )
        direct_wordbook = page.evaluate(
            """() => ({
              total: document.querySelector('#wordbookTotal')?.textContent || '',
              words: [...document.querySelectorAll('.wordbook-word strong')].map(n => n.textContent),
              badge: document.querySelector('#wordbookTabCount')?.textContent || ''
            })"""
        )
        if (
            direct_wordbook["total"] != "857 词"
            or direct_wordbook["badge"] != "857"
            or len(direct_wordbook["words"]) != 857
            or not all(word in direct_wordbook["words"] for word in marked_words)
        ):
            failures.append(f"direct wordbook switch={direct_wordbook}")

        page.locator('.vocab-switch[data-vocab-section="review"]').click()
        page.wait_for_function(
            "() => location.hash === '#vocab'",
            timeout=5000,
        )
        page.locator('.vocab-card[data-vocab-target="zhongkao"]').click()
        page.wait_for_function(
            "() => location.hash === '#vocab/zhongkao'",
            timeout=5000,
        )
        frame.locator(".word").first.wait_for(timeout=10000)

        page.locator("#vocabBackButton").click()
        page.wait_for_function(
            "() => location.hash === '#vocab'",
            timeout=5000,
        )
        vocab_back = page.evaluate(
            """() => ({
              hubVisible: !document.querySelector('#vocabReviewSection')?.hidden,
              paneHidden: document.querySelector('#vocabReviewPane')?.hidden,
              activeNav: document.querySelector('.nav-item.is-active span')?.textContent || '',
              wordbookCount: document.querySelector('#wordbookTabCount')?.textContent || ''
            })"""
        )
        if (
            not vocab_back["hubVisible"]
            or not vocab_back["paneHidden"]
            or vocab_back["activeNav"] != "词库"
            or vocab_back["wordbookCount"] != "857"
        ):
            failures.append(f"vocab back={vocab_back}")

        page.locator('.vocab-switch[data-vocab-section="wordbook"]').click()
        page.wait_for_function(
            "() => location.hash === '#vocab/wordbook'",
            timeout=5000,
        )
        page.wait_for_function(
            "() => document.querySelector('#wordbookTotal')?.textContent === '857 词'",
            timeout=5000,
        )
        wordbook = page.evaluate(
            """() => ({
              hash: location.hash,
              total: document.querySelector('#wordbookTotal')?.textContent || '',
              words: [...document.querySelectorAll('.wordbook-word strong')].map(n => n.textContent),
              filters: [...document.querySelectorAll('[data-wordbook-filter]')].map(n => ({
                id: n.dataset.wordbookFilter,
                label: n.textContent.trim(),
                active: n.getAttribute('aria-pressed') === 'true'
              })),
              shellRgb: (getComputedStyle(document.querySelector('.wordbook-shell'))
                .backgroundColor.match(/\\d+(?:\\.\\d+)?/g) || []).slice(0, 3).map(Number),
              overflow: document.documentElement.scrollWidth - window.innerWidth
            })"""
        )
        if (
            wordbook["hash"] != "#vocab/wordbook"
            or wordbook["total"] != "857 词"
            or len(wordbook["words"]) != 857
            or not all(word in wordbook["words"] for word in marked_words)
            or [item["id"] for item in wordbook["filters"]]
            != ["all", "zhongkao", "gaokao", "cet4", "cet6"]
            or not wordbook["filters"][0]["active"]
            or "857" not in wordbook["filters"][0]["label"]
            or "2" not in wordbook["filters"][1]["label"]
            or "855" not in wordbook["filters"][2]["label"]
            or len(wordbook["shellRgb"]) != 3
            or min(wordbook["shellRgb"]) < 200
            or wordbook["overflow"] > 1
        ):
            failures.append(f"wordbook={wordbook}")
        page.screenshot(path=str(wordbook_shot), full_page=False)

        page.locator('.wordbook-filter[data-wordbook-filter="zhongkao"]').click()
        page.wait_for_function(
            "() => document.querySelector('#wordbookTotal')?.textContent === '2 词'",
            timeout=5000,
        )
        with page.expect_download() as csv_download_info:
            page.locator("#exportWordbookCsv").click()
        csv_download = csv_download_info.value
        csv_path = Path(csv_download.path())
        csv_rows = list(
            csv.reader(csv_path.read_text(encoding="utf-8-sig").splitlines())
        )
        csv_words = [row[0] for row in csv_rows[1:]]
        if (
            not csv_download.suggested_filename.startswith("cipian-wordbook-")
            or not csv_download.suggested_filename.endswith(".csv")
            or csv_rows[0]
            != ["word", "category", "source_numbers", "status", "added_at"]
            or sorted(csv_words) != sorted(marked_words)
            or any(row[1] != "中考基础" for row in csv_rows[1:])
        ):
            failures.append(
                f"wordbook csv={csv_download.suggested_filename} rows={csv_rows}"
            )

        with page.expect_download() as txt_download_info:
            page.locator("#exportWordbookTxt").click()
        txt_download = txt_download_info.value
        txt_path = Path(txt_download.path())
        txt_text = txt_path.read_text(encoding="utf-8")
        txt_words = txt_text.rstrip("\r\n").split(" ")
        if (
            not txt_download.suggested_filename.startswith("cipian-wordbook-")
            or not txt_download.suggested_filename.endswith(".txt")
            or txt_text.rstrip("\r\n") != " ".join(txt_words)
            or len(txt_words) != len(set(txt_words))
            or sorted(txt_words) != sorted(marked_words)
        ):
            failures.append(
                f"wordbook txt={txt_download.suggested_filename} text={txt_text!r}"
            )
        exports = {
            "csv": {
                "filename": csv_download.suggested_filename,
                "rows": len(csv_rows) - 1,
            },
            "txt": {
                "filename": txt_download.suggested_filename,
                "rows": len(txt_words),
            },
        }
        page.wait_for_timeout(2900)

        detail_word = (
            page.locator(".wordbook-word strong").first.text_content().strip()
        )
        page.locator(".wordbook-word").first.click()
        page.wait_for_function(
            "() => location.hash.startsWith('#vocab/wordbook/zhongkao/')",
            timeout=5000,
        )
        page.wait_for_function(
            "() => !document.querySelector('#wordDetailMeaning')?.textContent.includes('正在加载')",
            timeout=5000,
        )
        word_detail = page.evaluate(
            """() => ({
              hash: location.hash,
              word: document.querySelector('#wordDetailWord')?.textContent || '',
              meaning: document.querySelector('#wordDetailMeaning')?.textContent?.trim() || '',
              collocations: [...document.querySelectorAll('.word-detail-collocation strong')]
                .map(node => node.textContent.trim()),
              category: document.querySelector('#wordDetailCategoryValue')?.textContent || '',
              level: document.querySelector('#wordDetailLevel')?.textContent || '',
              numbers: document.querySelector('#wordDetailNumbers')?.textContent || '',
              status: document.querySelector('#wordDetailStatus')?.textContent || '',
              sourceHref: document.querySelector('#wordDetailSourceLink')?.getAttribute('href') || '',
              cardRgb: (getComputedStyle(document.querySelector('.word-detail-card'))
                .backgroundColor.match(/\\d+(?:\\.\\d+)?/g) || []).slice(0, 3).map(Number),
              overflow: document.documentElement.scrollWidth - window.innerWidth
            })"""
        )
        if (
            word_detail["word"] != detail_word
            or not word_detail["meaning"]
            or word_detail["meaning"] == "释义暂缺"
            or not word_detail["collocations"]
            or word_detail["category"] != "中考基础摸底"
            or word_detail["level"] != "中考"
            or not word_detail["numbers"]
            or word_detail["status"] != "待复习"
            or word_detail["sourceHref"] != "#vocab/zhongkao"
            or len(word_detail["cardRgb"]) != 3
            or min(word_detail["cardRgb"]) < 200
            or word_detail["overflow"] > 1
        ):
            failures.append(f"word detail={word_detail}")
        page.screenshot(path=str(word_detail_shot), full_page=False)

        page.evaluate("() => { location.hash = '#vocab/wordbook/gaokao/abrupt'; }")
        page.wait_for_function(
            "() => location.hash === '#vocab/wordbook/gaokao/abrupt'",
            timeout=5000,
        )
        page.wait_for_function(
            "() => !document.querySelector('#wordDetailMeaning')?.textContent.includes('正在加载')",
            timeout=5000,
        )
        seeded_detail = page.evaluate(
            """() => ({
              word: document.querySelector('#wordDetailWord')?.textContent || '',
              meaning: document.querySelector('#wordDetailMeaning')?.textContent?.trim() || '',
              collocations: [...document.querySelectorAll('.word-detail-collocation strong')]
                .map(node => node.textContent.trim())
            })"""
        )
        if (
            seeded_detail["word"] != "abrupt"
            or "突然" not in seeded_detail["meaning"]
            or "abrupt change" not in seeded_detail["collocations"]
        ):
            failures.append(f"seeded word detail={seeded_detail}")

        page.locator("#backToWordbook").click()
        page.wait_for_function(
            "() => location.hash === '#vocab/wordbook'",
            timeout=5000,
        )
        page.locator('.wordbook-filter[data-wordbook-filter="cet4"]').click()
        filtered_wordbook = page.evaluate(
            """() => ({
              total: document.querySelector('#wordbookTotal')?.textContent || '',
              active: document.querySelector('.wordbook-filter.is-active')?.dataset.wordbookFilter || '',
              empty: document.querySelector('#wordbookList')?.textContent || ''
            })"""
        )
        if (
            filtered_wordbook["total"] != "0 词"
            or filtered_wordbook["active"] != "cet4"
            or "没有匹配" not in filtered_wordbook["empty"]
        ):
            failures.append(f"filtered wordbook={filtered_wordbook}")
        page.locator('.wordbook-filter[data-wordbook-filter="zhongkao"]').click()

        page.locator(".wordbook-word").first.click()
        page.wait_for_function(
            "() => location.hash.startsWith('#vocab/wordbook/zhongkao/')",
            timeout=5000,
        )
        page.locator("#removeWordButton").click()
        page.wait_for_function(
            "() => location.hash === '#vocab/wordbook'",
            timeout=5000,
        )
        after_remove = page.evaluate(
            """() => ({
              total: document.querySelector('#wordbookTotal')?.textContent || '',
              words: [...document.querySelectorAll('.wordbook-word strong')].map(n => n.textContent),
              badge: document.querySelector('#wordbookTabCount')?.textContent || ''
            })"""
        )
        if (
            after_remove["total"] != "1 词"
            or after_remove["badge"] != "856"
            or len(after_remove["words"]) != 1
            or detail_word in after_remove["words"]
        ):
            failures.append(f"remove word={after_remove}")

        page.locator('.nav-item[data-view-target="settings"]').click()
        page.wait_for_timeout(120)
        settings = page.evaluate(
            """() => ({
              visible: !document.querySelector('[data-view="settings"]').hidden,
              source: document.querySelector('#contentSourceHint')?.textContent || '',
              version: document.querySelector('#versionHint')?.textContent || ''
            })"""
        )
        if not settings["visible"]:
            failures.append("settings view not visible")
        if "./content" not in settings["source"]:
            failures.append(f"content source={settings['source']}")
        page.screenshot(path=str(settings_shot), full_page=False)

        page.locator("#checkUpdateButton").click()
        try:
            page.wait_for_function(
                "() => document.querySelector('#versionHint')?.textContent.includes('项哈希通过')",
                timeout=12000,
            )
        except PlaywrightTimeoutError:
            pass
        update_check = page.evaluate(
            """() => ({
              hint: document.querySelector('#versionHint')?.textContent || '',
              toast: document.querySelector('#toast')?.textContent || ''
            })"""
        )
        if "项哈希通过" not in update_check["hint"]:
            failures.append(f"update check={update_check}")

        page.goto(f"{url}?startup-regression=1", wait_until="domcontentloaded")
        page.wait_for_function(
            "() => document.querySelector('#heroTitle')?.textContent.includes('Who Should Pay')",
            timeout=5000,
        )
        page.goto(url, wait_until="networkidle")

        sw = page.evaluate(
            """async () => {
              if (!('serviceWorker' in navigator)) return { supported: false };
              const registration = await navigator.serviceWorker.ready;
              const readerUrl = document.querySelector('#startReading')?.href || '';
              const vocabUrl = new URL(
                './vocab/cet6/index.html',
                location.href
              ).href;
              const vocabCatalogUrl = new URL(
                './vocab/catalog.json',
                location.href
              ).href;
              const personalSeedUrl = new URL(
                './personal/seed-gaokao-855.json',
                location.href
              ).href;
              const wordDetailsUrl = new URL(
                './personal/word-details.json',
                location.href
              ).href;
              const cacheNames = await caches.keys();
              let cachedReader = false;
              let cachedManifest = false;
              let cachedVocabPage = false;
              let cachedVocabCatalog = false;
              let cachedPersonalSeed = false;
              let cachedWordDetails = false;
              for (const name of cacheNames) {
                const cache = await caches.open(name);
                if (await cache.match(readerUrl)) cachedReader = true;
                if (await cache.match('./content/manifest.json')) cachedManifest = true;
                if (await cache.match(vocabUrl)) cachedVocabPage = true;
                if (await cache.match(vocabCatalogUrl)) cachedVocabCatalog = true;
                if (await cache.match(personalSeedUrl)) cachedPersonalSeed = true;
                if (await cache.match(wordDetailsUrl)) cachedWordDetails = true;
              }
              return {
                supported: true,
                registered: Boolean(registration),
                active: Boolean(registration?.active),
                controller: Boolean(navigator.serviceWorker.controller),
                cachedReader,
                cachedManifest,
                cachedVocabPage,
                cachedVocabCatalog,
                cachedPersonalSeed,
                cachedWordDetails
              };
            }"""
        )
        if not sw["supported"] or not sw["registered"]:
            failures.append(f"service worker={sw}")
        if (
            not sw["active"]
            or not sw["cachedReader"]
            or not sw["cachedManifest"]
            or not sw["cachedVocabPage"]
            or not sw["cachedVocabCatalog"]
        ):
            failures.append(f"service worker precache={sw}")

        page.evaluate(
            """async () => {
              const urls = [
                new URL('./personal/seed-gaokao-855.json', location.href).href,
                new URL('./personal/word-details.json', location.href).href
              ];
              await Promise.all(urls.map(url => fetch(url, { cache: 'no-store' })));
              await new Promise(resolve => setTimeout(resolve, 800));
            }"""
        )
        deferred_cache = page.evaluate(
            """async () => {
              const seedUrl = new URL(
                './personal/seed-gaokao-855.json',
                location.href
              ).href;
              const detailsUrl = new URL(
                './personal/word-details.json',
                location.href
              ).href;
              let cachedSeed = false;
              let cachedDetails = false;
              for (const name of await caches.keys()) {
                const cache = await caches.open(name);
                if (await cache.match(seedUrl)) cachedSeed = true;
                if (await cache.match(detailsUrl)) cachedDetails = true;
              }
              return { cachedSeed, cachedDetails };
            }"""
        )
        if not deferred_cache["cachedSeed"] or not deferred_cache["cachedDetails"]:
            failures.append(f"deferred detail cache={deferred_cache}")

        enter_fault_window("offline:vocab")
        page.goto(f"{url}#vocab/cet6", wait_until="domcontentloaded")
        offline_vocab_frame = page.frame_locator("#vocabReviewFrame")
        offline_vocab_frame.locator(".word").first.wait_for(timeout=10000)
        offline_vocab = page.evaluate(
            """() => ({
              hash: location.hash,
              title: document.querySelector('#vocabReviewTitle')?.textContent || '',
              paneVisible: !document.querySelector('#vocabReviewPane')?.hidden,
              activeNav: document.querySelector('.nav-item.is-active span')?.textContent || ''
            })"""
        )
        offline_vocab_words = offline_vocab_frame.locator(".word").count()
        leave_fault_window()
        if (
            offline_vocab["hash"] != "#vocab/cet6"
            or offline_vocab["title"] != "六级增量摸底"
            or not offline_vocab["paneVisible"]
            or offline_vocab["activeNav"] != "词库"
            or offline_vocab_words != 1092
        ):
            failures.append(
                f"offline vocab={offline_vocab} words={offline_vocab_words}"
            )

        enter_fault_window("offline:wordbook")
        page.goto(f"{url}#vocab/wordbook", wait_until="domcontentloaded")
        page.wait_for_selector(".wordbook-word", timeout=10000)
        page.locator('.wordbook-filter[data-wordbook-filter="all"]').click()
        page.wait_for_function(
            "() => document.querySelector('#wordbookTotal')?.textContent === '856 词'",
            timeout=5000,
        )
        offline_wordbook = page.evaluate(
            """() => ({
              hash: location.hash,
              total: document.querySelector('#wordbookTotal')?.textContent || '',
              words: [...document.querySelectorAll('.wordbook-word strong')].map(n => n.textContent),
              activeNav: document.querySelector('.nav-item.is-active span')?.textContent || ''
            })"""
        )
        page.locator(".wordbook-word").first.click()
        page.wait_for_function(
            "() => location.hash.startsWith('#vocab/wordbook/')",
            timeout=5000,
        )
        page.wait_for_function(
            "() => !document.querySelector('#wordDetailMeaning')?.textContent.includes('正在加载')",
            timeout=5000,
        )
        offline_word_detail = page.evaluate(
            """() => ({
              hash: location.hash,
              word: document.querySelector('#wordDetailWord')?.textContent || '',
              meaning: document.querySelector('#wordDetailMeaning')?.textContent?.trim() || '',
              collocations: [...document.querySelectorAll('.word-detail-collocation strong')]
                .map(node => node.textContent.trim()),
              category: document.querySelector('#wordDetailCategoryValue')?.textContent || '',
              visible: !document.querySelector('#wordbookDetail')?.hidden
            })"""
        )
        leave_fault_window()
        if (
            offline_wordbook["hash"] != "#vocab/wordbook"
            or offline_wordbook["total"] != "856 词"
            or offline_wordbook["activeNav"] != "词库"
            or offline_word_detail["word"] not in offline_wordbook["words"]
            or offline_word_detail["category"]
            not in ("高考增量摸底", "中考基础摸底")
            or not offline_word_detail["meaning"]
            or offline_word_detail["meaning"] == "释义暂缺"
            or not offline_word_detail["collocations"]
            or not offline_word_detail["visible"]
        ):
            failures.append(
                f"offline wordbook={offline_wordbook} detail={offline_word_detail}"
            )

        enter_fault_window("offline:reader")
        page.goto(state["startHref"], wait_until="domcontentloaded")
        page.wait_for_selector('[data-section-kind="sentence"]', timeout=8000)
        fresh_offline_reader = page.evaluate(
            """() => ({
              title: document.title,
              hasSentence: Boolean(document.querySelector('[data-section-kind="sentence"]')),
              hasSelectionPanel: Boolean(document.querySelector('#selectionPanel')),
              hasHomeLink: Boolean(document.querySelector('[data-cipian-home="true"]')),
              articleCount: document.querySelectorAll('[data-article-id]').length
            })"""
        )
        leave_fault_window()
        if (
            not fresh_offline_reader["hasSentence"]
            or not fresh_offline_reader["hasSelectionPanel"]
            or not fresh_offline_reader["hasHomeLink"]
        ):
            failures.append(f"fresh offline reader={fresh_offline_reader}")
        if fresh_offline_reader["articleCount"] != 23:
            failures.append(
                f"fresh offline reader articles={fresh_offline_reader['articleCount']}"
            )

        page.goto(state["startHref"], wait_until="load")
        page.wait_for_timeout(500)
        reader = page.evaluate(
            """() => ({
              title: document.title,
              hasSentence: Boolean(document.querySelector('[data-section-kind="sentence"]')),
              hasSelectionPanel: Boolean(document.querySelector('#selectionPanel')),
              hasHomeLink: Boolean(document.querySelector('[data-cipian-home="true"]')),
              homeHref: document.querySelector('[data-cipian-home="true"]')?.href || '',
              articleCount: document.querySelectorAll('[data-article-id]').length,
              heroTitleSize: parseFloat(getComputedStyle(document.querySelector('.hero h1')).fontSize),
              articleTitleSize: parseFloat(getComputedStyle(document.querySelector('.article-head h2')).fontSize),
              articleTitleHeight: document.querySelector('.article-head h2').getBoundingClientRect().height,
              viewportHeight: window.innerHeight
            })"""
        )
        if not reader["hasSentence"] or not reader["hasSelectionPanel"]:
            failures.append(f"reader state={reader}")
        if reader["articleCount"] != 23:
            failures.append(f"reader articles={reader['articleCount']}")
        if not reader["hasHomeLink"]:
            failures.append("reader home link missing")
        if reader["homeHref"].rstrip("/") != url.rstrip("/"):
            failures.append(f"reader home href={reader['homeHref']}")
        if reader["heroTitleSize"] > 36:
            failures.append(f"reader hero title too large={reader['heroTitleSize']}")
        if reader["articleTitleSize"] > 27:
            failures.append(f"reader article title too large={reader['articleTitleSize']}")
        if reader["articleTitleHeight"] > reader["viewportHeight"] * 0.22:
            failures.append(
                f"reader article title takes too much viewport={reader['articleTitleHeight']}"
            )
        page.screenshot(path=str(reader_shot), full_page=False)

        if reader["hasHomeLink"]:
            page.locator('[data-cipian-home="true"]').click()
            page.wait_for_function(
                "() => document.querySelector('#heroTitle')?.textContent.includes('Who Should Pay')",
                timeout=5000,
            )
            home_navigation = page.evaluate(
                """() => ({
                  url: location.href,
                  title: document.querySelector('#heroTitle')?.textContent || ''
                })"""
            )
            if home_navigation["url"].rstrip("/") != url.rstrip("/"):
                failures.append(f"home navigation url={home_navigation['url']}")
            if "Who Should Pay" not in home_navigation["title"]:
                failures.append(f"home navigation title={home_navigation['title']}")
        else:
            home_navigation = {"url": "", "title": ""}

        enter_fault_window("offline:home")
        page.goto(url, wait_until="domcontentloaded")
        page.wait_for_function(
            "() => document.querySelector('#heroTitle')?.textContent.includes('Who Should Pay')",
            timeout=5000,
        )
        offline = page.evaluate(
            """() => ({
              online: navigator.onLine,
              title: document.querySelector('#heroTitle')?.textContent || '',
              connection: document.querySelector('#connectionText')?.textContent || ''
            })"""
        )
        if offline["online"] or "Who Should Pay" not in offline["title"]:
            failures.append(f"offline state={offline}")
        leave_fault_window()

        page.goto(f"{url}#vocab/cet6", wait_until="networkidle")
        cet6_frame = page.frame_locator("#vocabReviewFrame")
        cet6_frame.locator(".word").first.wait_for(timeout=10000)
        direct_vocab = page.evaluate(
            """() => ({
              hash: location.hash,
              visible: !document.querySelector('[data-view="vocab"]').hidden,
              cards: document.querySelectorAll('.vocab-card').length,
              title: document.querySelector('#vocabReviewTitle')?.textContent || '',
              framePath: new URL(document.querySelector('#vocabReviewFrame').src).pathname
            })"""
        )
        if (
            direct_vocab["hash"] != "#vocab/cet6"
            or not direct_vocab["visible"]
            or direct_vocab["cards"] != 4
            or direct_vocab["title"] != "六级增量摸底"
            or not direct_vocab["framePath"].endswith(
                "/vocab/cet6/index.html"
            )
        ):
            failures.append(f"direct vocab hash={direct_vocab}")

        cet6_word = cet6_frame.locator(".word").first.text_content().strip()
        cet6_frame.locator(".word").first.click()
        page.locator("#vocabBackButton").click()
        page.wait_for_function(
            "() => location.hash === '#vocab'",
            timeout=5000,
        )
        page.locator('.vocab-switch[data-vocab-section="wordbook"]').click()
        page.wait_for_function(
            "() => location.hash === '#vocab/wordbook'",
            timeout=5000,
        )
        page.locator('.wordbook-filter[data-wordbook-filter="cet6"]').click()
        cross_category = page.evaluate(
            """() => ({
              total: document.querySelector('#wordbookTotal')?.textContent || '',
              filters: [...document.querySelectorAll('[data-wordbook-filter]')].map(n => ({
                id: n.dataset.wordbookFilter,
                active: n.getAttribute('aria-pressed') === 'true',
                text: n.textContent.trim()
              })),
              words: [...document.querySelectorAll('.wordbook-word strong')].map(n => n.textContent)
            })"""
        )
        if (
            cross_category["total"] != "1 词"
            or cross_category["words"] != [cet6_word]
            or not next(
                item for item in cross_category["filters"] if item["id"] == "cet6"
            )["active"]
            or "1" not in next(
                item for item in cross_category["filters"] if item["id"] == "zhongkao"
            )["text"]
            or "855" not in next(
                item for item in cross_category["filters"] if item["id"] == "gaokao"
            )["text"]
            or "857" not in next(
                item for item in cross_category["filters"] if item["id"] == "all"
            )["text"]
        ):
            failures.append(f"cross-category wordbook={cross_category}")

        reading = {"error": "not run"}
        try:
            reading = run_reading_journey(
                page,
                url,
                SHOTS,
                screenshot_prefix,
                expected_mode=args.reading_pack_mode,
                expected_paper_count=args.reading_paper_count,
                expected_date=args.reading_expected_date,
                expected_exam_label=args.reading_expected_exam,
                expected_body_text=args.reading_body_text,
                expected_part_types=[
                    item.strip()
                    for item in args.reading_part_types.split(",")
                    if item.strip()
                ],
                expected_quality=args.reading_expected_quality,
                enter_fault_window=enter_fault_window,
                leave_fault_window=leave_fault_window,
            )
            failures.extend(reading.pop("failures", []))
        except Exception as error:
            failures.append(f"reading journey crashed: {error}")

        update_context = browser.new_context(
            viewport={"width": 390, "height": 844},
            service_workers="block",
        )
        update_page = update_context.new_page()
        update_page.route("**/release.json*", lambda route: route.abort())
        update_page.route("**/version.json*", lambda route: route.abort())
        update_page.goto(f"{url}#settings", wait_until="domcontentloaded")
        update_page.wait_for_function(
            """() => {
              const text = document.querySelector('#versionHint')?.textContent || '';
              return text.startsWith('当前 v') && !text.includes('载入中');
            }""",
            timeout=3000,
        )
        offline_version_hint = update_page.locator("#versionHint").text_content()
        update_context.close()

        browser.close()

    expected_console_errors: list[dict[str, str]] = []
    unexpected_console_errors: list[dict[str, str]] = []
    for error in console_errors:
        is_resource_failure = error["text"].startswith("Failed to load resource")
        window_id = int(error["windowId"])
        key = (window_id, error["url"])
        matched_expected_request = (
            is_resource_failure
            and window_id > 0
            and bool(error["url"])
            and expected_failed_requests.get(key, 0) > 0
        )
        if matched_expected_request:
            expected_console_errors.append(error)
            expected_failed_requests[key] -= 1
        else:
            unexpected_console_errors.append(error)

    unexpected_request_failures = [
        failure
        for failure in request_failures
        if failure["windowId"] == "0"
        and failure["code"] != "net::ERR_ABORTED"
    ]
    expected_network_failures = [
        failure for failure in request_failures if failure["windowId"] != "0"
    ]
    unused_expected_failures = [
        {"windowId": window_id, "url": url, "count": count}
        for (window_id, url), count in expected_failed_requests.items()
        if count > 0
    ]

    failures.extend(
        (
            f"console error: {error['text']} "
            f"(url={error['url'] or 'unknown'}, "
            f"faultWindow={error['faultWindow'] or 'none'})"
        )
        for error in unexpected_console_errors
    )
    failures.extend(
        (
            f"request failed: {failure['url']} "
            f"({failure['failure'] or 'unknown'}, "
            f"faultWindow={failure['faultWindow'] or 'none'})"
        )
        for failure in unexpected_request_failures
    )
    failures.extend(f"page error: {error}" for error in page_errors)
    report = {
        "status": "PASS" if not failures else "FAIL",
        "failures": failures,
        "today": state,
        "homeTypography": home_typography,
        "library": library,
        "vocab": vocab,
        "vocabDetail": vocab_detail,
        "vocabEmbeddedPage": frame_state,
        "vocabBack": vocab_back,
        "wordbook": wordbook_report(wordbook),
        "wordDetail": word_detail,
        "wordbookFiltered": filtered_wordbook,
        "wordbookAfterRemove": after_remove,
        "wordbookExports": exports,
        "settings": settings,
        "reader": reader,
        "serviceWorker": sw,
        "deferredDetailCache": deferred_cache,
        "pwaManifest": manifest,
        "updateCheck": update_check,
        "homeNavigation": home_navigation,
        "freshOfflineReader": fresh_offline_reader,
        "offlineVocab": {
            **offline_vocab,
            "words": offline_vocab_words,
        },
        "offlineWordbook": wordbook_report(offline_wordbook),
        "offlineWordDetail": offline_word_detail,
        "directVocab": direct_vocab,
        "crossCategoryWordbook": cross_category,
        "reading": reading,
        "offlineVersionHint": offline_version_hint,
        "offline": offline,
        "consoleAudit": {
            "expected": expected_console_errors,
            "unexpected": unexpected_console_errors,
            "requestFailures": request_failures,
            "expectedNetworkFailures": expected_network_failures,
            "unusedExpectedFailures": unused_expected_failures,
        },
        "screenshots": [
            str(today_shot),
            str(library_shot),
            str(vocab_shot),
            str(vocab_detail_shot),
            str(wordbook_shot),
            str(word_detail_shot),
            str(settings_shot),
            str(reader_shot),
            *reading.get("screenshots", []),
        ],
    }
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if not failures else 1


if __name__ == "__main__":
    raise SystemExit(main())
