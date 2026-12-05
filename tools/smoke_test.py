from __future__ import annotations

import argparse
import json
from pathlib import Path

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]
SHOTS = ROOT / "screenshots"
DEFAULT_URL = "http://127.0.0.1:4173/"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default=DEFAULT_URL)
    parser.add_argument("--report", default=str(ROOT / "smoke_report.json"))
    parser.add_argument("--screenshot-prefix", default="mobile")
    args = parser.parse_args()
    url = args.url.rstrip("/") + "/"
    screenshot_prefix = args.screenshot_prefix.strip() or "mobile"
    report_path = Path(args.report).resolve()

    SHOTS.mkdir(exist_ok=True)
    failures: list[str] = []
    console_errors: list[str] = []
    page_errors: list[str] = []

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 390, "height": 844})
        page.on(
            "console",
            lambda message: console_errors.append(message.text)
            if message.type == "error"
            else None,
        )
        page.on("pageerror", lambda error: page_errors.append(str(error)))
        page.goto(url, wait_until="networkidle")
        page.wait_for_function(
            "() => document.querySelector('#heroTitle')?.textContent.includes('Who Should Pay')",
            timeout=5000,
        )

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
        if state["nav"] != ["今天", "词库", "文库", "标记", "设置"]:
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
                hubHidden: document.querySelector('#vocabHub')?.hidden,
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
        page.screenshot(path=str(vocab_detail_shot), full_page=False)

        page.locator("#vocabBackButton").click()
        page.wait_for_function(
            "() => location.hash === '#vocab'",
            timeout=5000,
        )
        vocab_back = page.evaluate(
            """() => ({
              hubVisible: !document.querySelector('#vocabHub')?.hidden,
              paneHidden: document.querySelector('#vocabReviewPane')?.hidden,
              activeNav: document.querySelector('.nav-item.is-active span')?.textContent || ''
            })"""
        )
        if (
            not vocab_back["hubVisible"]
            or not vocab_back["paneHidden"]
            or vocab_back["activeNav"] != "词库"
        ):
            failures.append(f"vocab back={vocab_back}")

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
        page.wait_for_function(
            "() => document.querySelector('#versionHint')?.textContent.includes('项哈希通过')",
            timeout=12000,
        )
        update_check = page.evaluate(
            """() => ({
              hint: document.querySelector('#versionHint')?.textContent || '',
              toast: document.querySelector('#toast')?.textContent || ''
            })"""
        )
        if "10 项哈希通过" not in update_check["hint"]:
            failures.append(f"update check={update_check}")

        sw = page.evaluate(
            """async () => {
              if (!('serviceWorker' in navigator)) return { supported: false };
              const registration = await navigator.serviceWorker.ready;
              const readerUrl = document.querySelector('#startReading')?.href || '';
              const vocabUrl = new URL(
                './vocab/cet6/index.html?embed=1',
                location.href
              ).href;
              const cacheNames = await caches.keys();
              let cachedReader = false;
              let cachedManifest = false;
              let cachedVocabPage = false;
              for (const name of cacheNames) {
                const cache = await caches.open(name);
                if (await cache.match(readerUrl)) cachedReader = true;
                if (await cache.match('./content/manifest.json')) cachedManifest = true;
                if (await cache.match(vocabUrl)) cachedVocabPage = true;
              }
              return {
                supported: true,
                registered: Boolean(registration),
                active: Boolean(registration?.active),
                controller: Boolean(navigator.serviceWorker.controller),
                cachedReader,
                cachedManifest,
                cachedVocabPage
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
        ):
            failures.append(f"service worker precache={sw}")

        page.context.set_offline(True)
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
        page.context.set_offline(False)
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

        page.context.set_offline(True)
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
        page.context.set_offline(False)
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

        page.context.set_offline(True)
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
        page.context.set_offline(False)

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

        browser.close()

    failures.extend(f"console error: {error}" for error in console_errors)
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
        "settings": settings,
        "reader": reader,
        "serviceWorker": sw,
        "pwaManifest": manifest,
        "updateCheck": update_check,
        "homeNavigation": home_navigation,
        "freshOfflineReader": fresh_offline_reader,
        "offlineVocab": {
            **offline_vocab,
            "words": offline_vocab_words,
        },
        "directVocab": direct_vocab,
        "offline": offline,
        "screenshots": [
            str(today_shot),
            str(library_shot),
            str(vocab_shot),
            str(vocab_detail_shot),
            str(settings_shot),
            str(reader_shot),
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
