from __future__ import annotations

from collections.abc import Callable
from pathlib import Path


EXPECTED_PART_TYPES = [
    "writing",
    "reading_cloze",
    "reading_matching",
    "reading_choice",
    "translation",
]
READING_SHELL_CACHE_FILES = [
    "reading/index.html",
    "reading/reader.html",
    "reading/pack.js",
    "reading/packs/config.json",
]
EXPECTED_LABELS = list("ABCDEFGHIJKLMNO")


def default_cache_files(mode: str) -> list[str]:
    files = list(READING_SHELL_CACHE_FILES)
    if mode == "synthetic":
        files.extend(
            [
                "reading/packs/synthetic/manifest.json",
                "reading/packs/synthetic/papers/synthetic-paper.json",
            ]
        )
    elif mode == "private":
        files.append("reading/packs/private/manifest.json")
    return files


def run_reading_journey(
    page,
    base_url: str,
    shots: Path,
    prefix: str,
    *,
    expected_mode: str = "synthetic",
    expected_paper_count: int = 1,
    expected_date: str = "2024.12",
    expected_exam_label: str = "2024 年 12 月",
    expected_body_text: str = "The quiet discipline of reading",
    expected_part_types: list[str] | None = None,
    expected_quality: str = "干净文本",
    expected_cache_files: list[str] | None = None,
    expect_default_reading: bool = True,
    enter_fault_window: Callable[[str], None] | None = None,
    leave_fault_window: Callable[[], None] | None = None,
) -> dict:
    failures: list[str] = []
    screenshots: list[str] = []
    base_url = base_url.rstrip("/") + "/"
    viewport_reports: dict[str, dict] = {}
    expected_parts = (
        list(EXPECTED_PART_TYPES)
        if expected_part_types is None
        else list(expected_part_types)
    )
    cache_files = (
        default_cache_files(expected_mode)
        if expected_cache_files is None
        else list(expected_cache_files)
    )
    reader_url = ""
    reader_paper_url = ""

    for label, width, height in (
        ("mobile", 390, 844),
        ("desktop", 1440, 900),
    ):
        page.set_viewport_size({"width": width, "height": height})
        page.goto(f"{base_url}#library", wait_until="networkidle")
        entry = page.locator("#cet6ReadingEntry")
        entry.wait_for(state="visible", timeout=5000)
        entry_href = entry.get_attribute("href") or ""
        if not entry_href.endswith("reading/index.html"):
            failures.append(f"{label} reading entry href={entry_href}")
        entry_state = page.evaluate(
            """() => ({
              overflow: document.documentElement.scrollWidth - window.innerWidth,
              visible: Boolean(document.querySelector('#cet6ReadingEntry')?.getBoundingClientRect().width)
            })"""
        )
        if not entry_state["visible"] or entry_state["overflow"] > 1:
            failures.append(f"{label} reading entry={entry_state}")

        entry.click()
        page.wait_for_url("**/reading/index.html", timeout=5000)
        page.wait_for_function(
            """count => {
              const status = document.querySelector('#readingCatalogStatus')?.textContent.trim() || '';
              const papers = document.querySelectorAll('#paperList [data-paper-open]').length;
              return !status.includes('正在载入') && papers === count;
            }""",
            arg=expected_paper_count,
            timeout=5000,
        )
        catalog = page.evaluate(
            """() => ({
              status: document.querySelector('#readingCatalogStatus')?.textContent.trim() || '',
              mode: document.body.dataset.packMode || '',
              paperCount: document.querySelectorAll('#paperList [data-paper-open]').length,
              firstDate: document.querySelector('#paperList .paper-date')?.textContent.trim() || '',
              firstTitle: document.querySelector('#paperList .paper-card-body strong')?.textContent.trim() || '',
              firstMeta: document.querySelector('#paperList .paper-card-body small')?.textContent.trim() || '',
              quality: document.querySelector('#paperList .paper-card-side span:last-child')?.textContent.trim() || '',
              overflow: document.documentElement.scrollWidth - window.innerWidth
            })"""
        )
        if catalog["paperCount"] != expected_paper_count:
            failures.append(f"{label} reading catalog papers={catalog}")
        if catalog["mode"] != expected_mode:
            failures.append(f"{label} reading catalog mode={catalog}")
        if "内容包" not in catalog["status"]:
            failures.append(f"{label} reading catalog status={catalog}")
        if expected_date and catalog["firstDate"] != expected_date:
            failures.append(f"{label} reading catalog date={catalog}")
        if expected_exam_label and expected_exam_label not in catalog["firstMeta"]:
            failures.append(f"{label} reading catalog exam label={catalog}")
        if catalog["overflow"] > 1:
            failures.append(f"{label} reading catalog overflow={catalog['overflow']}")
        catalog_shot = shots / f"{prefix}_{label}_reading_catalog.png"
        page.screenshot(path=str(catalog_shot), full_page=False)
        screenshots.append(str(catalog_shot))

        page.locator("#paperList [data-paper-open]").first.click()
        page.wait_for_url("**/reading/reader.html*", timeout=5000)
        page.wait_for_function(
            """expected => {
              const title = document.querySelector('#paperTitle')?.textContent.trim() || '';
              const parts = [...document.querySelectorAll('[data-part-type]')];
              const statusHidden = document.querySelector('#readerStatus')?.hidden === true;
              return statusHidden && !title.includes('正在载入') && parts.length === expected;
            }""",
            arg=len(expected_parts),
            timeout=5000,
        )
        reader_url = page.url
        reader = page.evaluate(
            """() => ({
              title: document.querySelector('#paperTitle')?.textContent.trim() || '',
              exam: document.querySelector('#paperExam')?.textContent.trim() || '',
              quality: document.querySelector('#paperQuality')?.textContent.trim() || '',
              types: [...document.querySelectorAll('[data-part-type]')].map(
                node => node.dataset.partType || ''
              ),
              navTargets: [...document.querySelectorAll('#partNav [data-part-target]')].map(
                node => node.dataset.partTarget || ''
              ),
              navCount: document.querySelectorAll('#partNav [data-part-target]').length,
              activePart:
                document.querySelector('#partNav [aria-current="location"]')?.dataset.partTarget || '',
              activePartType: document.getElementById(
                document.querySelector('#partNav [aria-current="location"]')?.dataset.partTarget || ''
              )?.dataset.partType || '',
              paperUrl: performance.getEntriesByType('resource')
                .map(entry => entry.name)
                .find(name => name.includes('/papers/') && name.endsWith('.json')) || '',
              bodyText: document.querySelector('#paperParts')?.textContent || '',
              overflow: document.documentElement.scrollWidth - window.innerWidth
            })"""
        )
        reader_paper_url = reader["paperUrl"] or reader_paper_url
        if reader["types"] != expected_parts:
            failures.append(f"{label} reading reader parts={reader['types']}")
        if reader["navCount"] != len(expected_parts):
            failures.append(f"{label} reading reader nav count={reader['navCount']}")
        if (
            expect_default_reading
            and not reader["activePartType"].startswith("reading_")
        ):
            failures.append(f"{label} reading reader default part={reader['activePart']}")
        if expected_body_text and expected_body_text not in reader["bodyText"]:
            failures.append(f"{label} reading reader synthetic passage missing")
        if expected_exam_label and expected_exam_label not in reader["exam"]:
            failures.append(f"{label} reading reader exam label={reader['exam']}")
        if expected_quality and reader["quality"] != expected_quality:
            failures.append(f"{label} reading reader quality={reader['quality']}")
        if reader["overflow"] > 1:
            failures.append(f"{label} reading reader overflow={reader['overflow']}")

        if expected_mode == "synthetic":
            page.wait_for_selector(".exam-figure img", timeout=5000)
            page.wait_for_timeout(300)
        layout = page.evaluate(
            """() => {
              const rect = (selector) => {
                const node = document.querySelector(selector);
                if (!node) return null;
                const box = node.getBoundingClientRect();
                return { left: box.left, width: box.width };
              };
              const firstPassage = document.querySelector('.exam-passage');
              const optionNodes = [
                ...document.querySelectorAll('.exam-question .exam-option')
              ].slice(0, 4);
              const wordsPerLine = (() => {
                const counts = [];
                const paragraphs = [
                  ...document.querySelectorAll(
                    '[data-part-type="reading_choice"] .exam-passage p'
                  )
                ];
                for (const paragraph of paragraphs) {
                  const textNode = [...paragraph.childNodes].find(
                    (node) =>
                      node.nodeType === Node.TEXT_NODE && node.textContent.trim()
                  );
                  if (!textNode) continue;
                  const words = [...textNode.textContent.matchAll(/\\S+/g)];
                  if (!words.length) continue;
                  const rows = new Map();
                  for (const match of words) {
                    const range = document.createRange();
                    range.setStart(textNode, match.index);
                    range.setEnd(textNode, match.index + match[0].length);
                    const top = Math.round(
                      range.getBoundingClientRect().top
                    );
                    rows.set(top, (rows.get(top) || 0) + 1);
                  }
                  const ordered = [...rows.entries()]
                    .sort((a, b) => a[0] - b[0])
                    .map(([, count]) => count);
                  if (ordered.length > 1) counts.push(...ordered.slice(0, -1));
                }
                counts.sort((a, b) => a - b);
                const median = counts.length
                  ? (counts.length % 2
                      ? counts[(counts.length - 1) / 2]
                      : (
                          counts[counts.length / 2 - 1] +
                          counts[counts.length / 2]
                        ) / 2)
                  : 0;
                return { counts, median };
              })();
              const figures = [...document.querySelectorAll('.exam-figure')].map(
                (figure) => {
                  const image = figure.querySelector('img');
                  return {
                    alt: image?.getAttribute('alt') ?? null,
                    decorative: figure.classList.contains('is-decorative'),
                    naturalWidth: image?.naturalWidth || 0,
                    caption:
                      figure.querySelector('figcaption')?.textContent.trim() || ''
                  };
                }
              );
              const viewportWidth = document.documentElement.clientWidth;
              const contentOverflow = [
                ...document.querySelectorAll(
                  '.exam-part, .exam-figure, .word-bank, .exam-passage'
                )
              ].reduce((maximum, node) => {
                const box = node.getBoundingClientRect();
                return Math.max(
                  maximum,
                  Math.ceil(box.right - viewportWidth),
                  Math.ceil(-box.left)
                );
              }, 0);
              return {
                writing: rect('[data-part-type="writing"] .exam-column'),
                passage: rect('.exam-passage'),
                wordBank: rect('.word-bank'),
                translation: rect('.translation-prompt'),
                clozeBlanks: document.querySelectorAll('.cloze-blank').length,
                wordBankLabels: [
                  ...document.querySelectorAll('.word-bank-item')
                ].map((node) => node.textContent.split(')')[0].trim()),
                matchingLabels: [
                  ...document.querySelectorAll(
                    '[data-part-type="reading_matching"] .paragraph-label'
                  )
                ].map((node) => node.textContent.replace(')', '').trim()),
                statementCount: document.querySelectorAll(
                  '[data-part-type="reading_matching"] .exam-statements p'
                ).length,
                figures,
                fontControlsVisible:
                  !document.querySelector('#readerTools')?.hidden,
                textAlign: firstPassage
                  ? getComputedStyle(firstPassage).textAlign
                  : '',
                optionColumns: new Set(
                  optionNodes.map((node) =>
                    Math.round(node.getBoundingClientRect().left)
                  )
                ).size,
                contentOverflow,
                wordsPerLine
              };
            }"""
        )
        width_delta = (
            abs(layout["writing"]["width"] - layout["passage"]["width"])
            if layout["writing"] and layout["passage"]
            else 999
        )
        left_delta = (
            abs(layout["writing"]["left"] - layout["passage"]["left"])
            if layout["writing"] and layout["passage"]
            else 999
        )
        word_bank_width_delta = (
            abs(layout["wordBank"]["width"] - layout["passage"]["width"])
            if layout["wordBank"] and layout["passage"]
            else 999
        )
        word_bank_left_delta = (
            abs(layout["wordBank"]["left"] - layout["passage"]["left"])
            if layout["wordBank"] and layout["passage"]
            else 999
        )
        translation_width_delta = (
            abs(layout["translation"]["width"] - layout["passage"]["width"])
            if layout["translation"] and layout["passage"]
            else 999
        )
        if width_delta > 2 or left_delta > 2:
            failures.append(
                f"{label} reading writing column={layout['writing']} "
                f"passage={layout['passage']}"
            )
        if word_bank_width_delta > 2 or word_bank_left_delta > 2:
            failures.append(
                f"{label} reading word bank={layout['wordBank']} "
                f"passage={layout['passage']}"
            )
        if translation_width_delta > 2:
            failures.append(
                f"{label} reading translation width={layout['translation']} "
                f"passage={layout['passage']}"
            )
        if layout["contentOverflow"] > 1:
            failures.append(
                f"{label} reading content overflow={layout['contentOverflow']}"
            )
        if not layout["fontControlsVisible"]:
            failures.append(f"{label} reading font controls hidden")
        if label == "mobile":
            if layout["textAlign"] != "left":
                failures.append(f"{label} reading text align={layout['textAlign']}")
            if layout["optionColumns"] != 1:
                failures.append(
                    f"{label} reading option columns={layout['optionColumns']}"
                )
        if expected_mode == "synthetic":
            if layout["clozeBlanks"] != 10:
                failures.append(
                    f"{label} reading cloze blanks={layout['clozeBlanks']}"
                )
            if layout["wordBankLabels"] != EXPECTED_LABELS:
                failures.append(
                    f"{label} reading word bank labels={layout['wordBankLabels']}"
                )
            if layout["matchingLabels"] != EXPECTED_LABELS:
                failures.append(
                    f"{label} reading matching labels={layout['matchingLabels']}"
                )
            if layout["statementCount"] != 10:
                failures.append(
                    f"{label} reading statements={layout['statementCount']}"
                )
            content_figures = [
                figure for figure in layout["figures"] if not figure["decorative"]
            ]
            decorative_figures = [
                figure for figure in layout["figures"] if figure["decorative"]
            ]
            if (
                len(content_figures) != 1
                or not content_figures[0]["alt"]
                or not content_figures[0]["naturalWidth"]
                or not content_figures[0]["caption"]
            ):
                failures.append(
                    f"{label} reading content figure={layout['figures']}"
                )
            if (
                len(decorative_figures) != 1
                or decorative_figures[0]["alt"] != ""
                or not decorative_figures[0]["naturalWidth"]
                or decorative_figures[0]["caption"]
            ):
                failures.append(
                    f"{label} reading decorative figure={layout['figures']}"
                )
            if (
                label == "desktop"
                and not 15 <= layout["wordsPerLine"]["median"] <= 17
            ):
                failures.append(
                    f"{label} reading words per line={layout['wordsPerLine']}"
                )
        reader_shot = shots / f"{prefix}_{label}_reading_reader.png"
        page.screenshot(path=str(reader_shot), full_page=False)
        screenshots.append(str(reader_shot))

        nav_states = []
        for target in reader["navTargets"]:
            page.locator(f'#partNav [data-part-target="{target}"]').click()
            page.wait_for_function(
                """target => {
                  const nav = document.querySelector('#partNav [aria-current="location"]');
                  return nav?.dataset.partTarget === target
                    && Boolean(document.getElementById(target));
                }""",
                arg=target,
                timeout=3000,
            )
            nav_states.append(
                page.evaluate(
                    """() => ({
                      active: document.querySelector('#partNav [aria-current="location"]')
                        ?.dataset.partTarget || '',
                      bodyPart: document.body.dataset.activePart || ''
                    })"""
                )
            )
        if any(
            state["active"] != target or state["bodyPart"] != target
            for target, state in zip(reader["navTargets"], nav_states)
        ):
            failures.append(f"{label} reading part navigation={nav_states}")

        initial_font_size = page.evaluate(
            """() => Number.parseFloat(
              getComputedStyle(document.querySelector('.exam-passage')).fontSize
            )"""
        )
        page.locator("#fontLarger").click()
        page.wait_for_function(
            """previous => Number.parseFloat(
              getComputedStyle(document.querySelector('.exam-passage')).fontSize
            ) > previous""",
            arg=initial_font_size,
            timeout=3000,
        )
        larger_font_size = page.evaluate(
            """() => Number.parseFloat(
              getComputedStyle(document.querySelector('.exam-passage')).fontSize
            )"""
        )
        larger_state = page.evaluate(
            """() => ({
              types: [...document.querySelectorAll('[data-part-type]')].map(
                node => node.dataset.partType || ''
              ),
              navTargets: [...document.querySelectorAll('#partNav [data-part-target]')].map(
                node => node.dataset.partTarget || ''
              ),
              activePart:
                document.querySelector('#partNav [aria-current="location"]')?.dataset.partTarget || '',
              overflow: document.documentElement.scrollWidth - window.innerWidth
            })"""
        )
        page.locator("#fontSmaller").click()
        page.wait_for_function(
            """previous => Math.abs(
              Number.parseFloat(
                getComputedStyle(document.querySelector('.exam-passage')).fontSize
              ) - previous
            ) < 0.1""",
            arg=initial_font_size,
            timeout=3000,
        )
        page.locator("#fontReset").click()
        if (
            larger_font_size <= initial_font_size
            or larger_state["types"] != expected_parts
            or larger_state["navTargets"] != reader["navTargets"]
            or larger_state["activePart"] != reader["navTargets"][-1]
            or larger_state["overflow"] > 1
        ):
            failures.append(
                f"{label} reading font test initial={initial_font_size} "
                f"larger={larger_font_size} state={larger_state}"
            )

        page.goto(
            f"{base_url}reading/index.html?pack=missing",
            wait_until="networkidle",
        )
        page.wait_for_function(
            """() => document.querySelector('#readingCatalogStatus')?.dataset.code === 'PACK_MISSING'""",
            timeout=5000,
        )
        missing = page.evaluate(
            """() => ({
              status: document.querySelector('#readingCatalogStatus')?.textContent.trim() || '',
              code: document.querySelector('#readingCatalogStatus')?.dataset.code || '',
              paperCount: document.querySelectorAll('#paperList [data-paper-open]').length,
              empty: document.querySelector('#paperList')?.textContent.trim() || '',
              overflow: document.documentElement.scrollWidth - window.innerWidth
            })"""
        )
        if missing["paperCount"] != 0 or not missing["empty"]:
            failures.append(f"{label} reading missing pack={missing}")
        if missing["overflow"] > 1:
            failures.append(f"{label} reading missing overflow={missing['overflow']}")
        missing_shot = shots / f"{prefix}_{label}_reading_missing.png"
        page.screenshot(path=str(missing_shot), full_page=False)
        screenshots.append(str(missing_shot))
        viewport_reports[label] = {
            "entry": entry_state,
            "catalog": catalog,
            "reader": reader,
            "layout": layout,
            "navigation": nav_states,
            "fontTest": {
                "initial": initial_font_size,
                "larger": larger_font_size,
                "state": larger_state,
            },
            "missingPack": missing,
        }

    cache = page.evaluate(
        """async ({ base, files, extraUrls }) => {
          const required = [
            ...files.map(file => new URL(file, base).href),
            ...extraUrls
          ];
          const result = {};
          const cacheNames = await caches.keys();
          for (const url of required) {
            result[url] = false;
            for (const name of cacheNames) {
              const hit = await (await caches.open(name)).match(url);
              if (hit) {
                result[url] = true;
                break;
              }
            }
          }
          return { cacheNames, files: result };
        }""",
        {
            "base": base_url,
            "files": cache_files,
            "extraUrls": [reader_paper_url] if reader_paper_url else [],
        },
    )
    missing_cache = [file for file, cached in cache["files"].items() if not cached]
    if missing_cache:
        failures.append(f"reading cache missing={missing_cache}")

    offline_reader = {"error": ""}
    if enter_fault_window is not None:
        enter_fault_window("offline:reading-reader")
    else:
        page.context.set_offline(True)
    try:
        page.goto(
            reader_url,
            wait_until="domcontentloaded",
        )
        page.wait_for_function(
            """expected => {
              const parts = document.querySelectorAll('#paperParts [data-part-type]').length;
              return parts === expected
                && document.querySelector('#readerStatus')?.hidden === true;
            }""",
            arg=len(expected_parts),
            timeout=8000,
        )
        offline_reader = page.evaluate(
            """() => ({
              title: document.querySelector('#paperTitle')?.textContent.trim() || '',
              partCount: document.querySelectorAll('#paperParts [data-part-type]').length,
              statusCode: document.querySelector('#readerStatus')?.dataset.code || '',
              bodyText: document.querySelector('#paperParts')?.textContent || ''
            })"""
        )
    except Exception as error:
        offline_reader = {"error": str(error)}
    finally:
        if leave_fault_window is not None:
            leave_fault_window()
        else:
            page.context.set_offline(False)
    if (
        offline_reader.get("error")
        or offline_reader.get("partCount") != len(expected_parts)
        or (
            expected_body_text
            and expected_body_text not in offline_reader.get("bodyText", "")
        )
    ):
        failures.append(f"reading offline reader={offline_reader}")

    error_states: dict[str, dict] = {}

    def probe_error_state(
        name: str,
        url: str,
        route_pattern: str,
        route_handler,
        expected_code: str,
    ) -> None:
        browser = page.context.browser
        if browser is None:
            failures.append(f"reading error probe {name}: browser unavailable")
            return
        context = browser.new_context(
            viewport={"width": 390, "height": 844},
            service_workers="block",
        )
        probe = context.new_page()
        try:
            probe.route(route_pattern, route_handler)
            probe.goto(url, wait_until="domcontentloaded")
            probe.wait_for_function(
                """() => Boolean(
                  document.querySelector('#readingCatalogStatus')?.dataset.code
                  || document.querySelector('#readerStatus')?.dataset.code
                )""",
                timeout=5000,
            )
            state = probe.evaluate(
                """() => ({
                  code:
                    document.querySelector('#readingCatalogStatus')?.dataset.code
                    || document.querySelector('#readerStatus')?.dataset.code
                    || '',
                  status:
                    document.querySelector('#readingCatalogStatus')?.textContent.trim()
                    || document.querySelector('#readerStatus')?.textContent.trim()
                    || ''
                })"""
            )
            error_states[name] = state
            if state["code"] != expected_code:
                failures.append(
                    f"reading error probe {name}: expected {expected_code}, got {state}"
                )
        except Exception as error:
            failures.append(f"reading error probe {name} crashed: {error}")
        finally:
            context.close()

    probe_error_state(
        "network",
        f"{base_url}reading/index.html?pack=synthetic",
        "**/reading/packs/synthetic/manifest.json",
        lambda route: route.abort(),
        "NETWORK_UNAVAILABLE",
    )
    probe_error_state(
        "manifest_invalid",
        f"{base_url}reading/index.html?pack=synthetic",
        "**/reading/packs/synthetic/manifest.json",
        lambda route: route.fulfill(
            status=200,
            content_type="application/json",
            body="{not-json",
        ),
        "MANIFEST_INVALID",
    )
    probe_error_state(
        "paper_invalid",
        f"{base_url}reading/reader.html?pack=synthetic#paper=synthetic-paper",
        "**/reading/packs/synthetic/papers/synthetic-paper.json",
        lambda route: route.fulfill(
            status=200,
            content_type="application/json",
            body="{not-json",
        ),
        "PAPER_INVALID",
    )

    return {
        "failures": failures,
        "viewports": viewport_reports,
        "cache": cache,
        "offlineReader": offline_reader,
        "errorStates": error_states,
        "screenshots": screenshots,
    }
