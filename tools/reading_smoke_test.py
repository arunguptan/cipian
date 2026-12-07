from __future__ import annotations

from pathlib import Path


EXPECTED_PART_TYPES = [
    "writing",
    "reading_cloze",
    "reading_matching",
    "reading_choice",
    "translation",
]


def run_reading_journey(page, base_url: str, shots: Path, prefix: str) -> dict:
    failures: list[str] = []
    screenshots: list[str] = []
    base_url = base_url.rstrip("/") + "/"

    page.goto(f"{base_url}#library", wait_until="networkidle")
    entry = page.locator("#cet6ReadingEntry")
    entry.wait_for(state="visible", timeout=5000)
    entry_href = entry.get_attribute("href") or ""
    if not entry_href.endswith("reading/index.html"):
        failures.append(f"reading entry href={entry_href}")

    entry.click()
    page.wait_for_url("**/reading/index.html", timeout=5000)
    page.wait_for_function(
        """() => {
          const status = document.querySelector('#readingCatalogStatus')?.textContent.trim() || '';
          return status.length > 0
            && document.querySelectorAll('#paperList [data-paper-open]').length > 0;
        }""",
        timeout=5000,
    )
    catalog = page.evaluate(
        """() => ({
          status: document.querySelector('#readingCatalogStatus')?.textContent.trim() || '',
          mode: document.body.dataset.packMode || '',
          paperCount: document.querySelectorAll('#paperList [data-paper-open]').length,
          overflow: document.documentElement.scrollWidth - window.innerWidth
        })"""
    )
    if catalog["paperCount"] != 1:
        failures.append(f"reading catalog={catalog}")
    if "内容包" not in catalog["status"]:
        failures.append(f"reading catalog status={catalog}")
    if catalog["overflow"] > 1:
        failures.append(f"reading catalog mobile overflow={catalog['overflow']}")
    catalog_shot = shots / f"{prefix}_reading_catalog.png"
    page.screenshot(path=str(catalog_shot), full_page=False)
    screenshots.append(str(catalog_shot))

    page.locator("#paperList [data-paper-open]").first.click()
    page.wait_for_url("**/reading/reader.html*", timeout=5000)
    page.wait_for_function(
        "() => Boolean(document.querySelector('#paperTitle')?.textContent.trim())",
        timeout=5000,
    )
    reader = page.evaluate(
        """() => ({
          title: document.querySelector('#paperTitle')?.textContent.trim() || '',
          types: [...document.querySelectorAll('[data-part-type]')].map(
            node => node.dataset.partType || ''
          ),
          navCount: document.querySelectorAll('#partNav [data-part-target]').length,
          activePart:
            document.querySelector('#partNav [aria-current="location"]')?.dataset.partTarget || '',
          bodyText: document.querySelector('#paperParts')?.textContent || '',
          overflow: document.documentElement.scrollWidth - window.innerWidth
        })"""
    )
    if reader["types"] != EXPECTED_PART_TYPES:
        failures.append(f"reading reader parts={reader['types']}")
    if reader["navCount"] != len(EXPECTED_PART_TYPES):
        failures.append(f"reading reader nav count={reader['navCount']}")
    if not reader["activePart"].startswith("reading-"):
        failures.append(f"reading reader default part={reader['activePart']}")
    if "The quiet discipline of reading" not in reader["bodyText"]:
        failures.append("reading reader synthetic passage missing")
    if reader["overflow"] > 1:
        failures.append(f"reading reader mobile overflow={reader['overflow']}")
    reader_shot = shots / f"{prefix}_reading_reader.png"
    page.screenshot(path=str(reader_shot), full_page=False)
    screenshots.append(str(reader_shot))

    page.set_viewport_size({"width": 1440, "height": 900})
    page.wait_for_timeout(120)
    desktop_overflow = page.evaluate(
        "() => document.documentElement.scrollWidth - window.innerWidth"
    )
    if desktop_overflow > 1:
        failures.append(f"reading reader desktop overflow={desktop_overflow}")

    page.goto(f"{base_url}reading/index.html?pack=missing", wait_until="networkidle")
    page.wait_for_function(
        "() => document.querySelector('#readingCatalogStatus')?.textContent.includes('内容包未安装')",
        timeout=5000,
    )
    missing = page.evaluate(
        """() => ({
          status: document.querySelector('#readingCatalogStatus')?.textContent.trim() || '',
          paperCount: document.querySelectorAll('#paperList [data-paper-open]').length,
          overflow: document.documentElement.scrollWidth - window.innerWidth
        })"""
    )
    if missing["paperCount"] != 0:
        failures.append(f"reading missing pack={missing}")
    if missing["overflow"] > 1:
        failures.append(f"reading missing mobile overflow={missing['overflow']}")
    missing_shot = shots / f"{prefix}_reading_missing.png"
    page.screenshot(path=str(missing_shot), full_page=False)
    screenshots.append(str(missing_shot))

    return {
        "failures": failures,
        "catalog": catalog,
        "reader": reader,
        "desktopOverflow": desktop_overflow,
        "missingPack": missing,
        "screenshots": screenshots,
    }
