#!/usr/bin/env python3
"""Build the offline word-detail data used by the static 词篇 wordbook.

The published site only needs the generated JSON.  This tool is a maintenance
helper: it reads the authoritative vocabulary catalog, ECDICT (MIT), and an
optional Datamuse cache, then writes deterministic local detail records.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import heapq
import json
import math
import re
import tempfile
import time
import unicodedata
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
ECDICT_URL = "https://github.com/skywind3000/ECDICT/raw/master/ecdict.csv"
ECDICT_SHA256 = "d1ecbdf9ee2b920afb6f430ca6b6bb9f559588cf0dff86e04bd255f9390843cc"
TOKEN_RE = re.compile(r"[a-z]+(?:'[a-z]+)?")
SPACE_RE = re.compile(r"\s+")

STOPWORDS = set(
    """
    a an the and or but if of to in on at for from by with as is are was were
    be been being it this that these those i you he she we they me him her us
    them my your his its our their not no nor do does did have has had can could
    may might must shall should will would there here so than then too very just
    about into over under after before out up down off again further once all
    any both each few more most other some such only own same what when where
    which who whom whose why how himself herself itself myself yourself
    themselves ourselves yourselves one ones enough also much many another every
    either neither thus hence therefore however although though while whereas
    because since unless until during without within upon via per etc among
    between through toward towards against across around behind beside besides
    below beneath beyond despite inside outside onto throughout underneath
    unlike versus within sur du des les une pour avec dans droit
    """.split()
)
BROKEN_TOKENS = set(
    """
    s t d m re ve ll ing ed ly er est ment ments tion tions ness less ful
    ous ive al ii iii iv v vi vii viii ix x
    """.split()
)
GENERIC_VERBS = set(
    """
    say says said ask asks asked come comes came go goes went tell tells told
    reply replies replied look looks looked seem seems seemed become becomes
    became get gets got make makes made take takes took give gives gave have has
    had do does did anything something nothing someone somebody anyone anybody
    """.split()
)
GENERIC_CANDIDATES = set(
    """
    great little new different certain various many more less much
    """.split()
)
NUMBER_WORDS = set(
    "zero one two three four five six seven eight nine ten eleven twelve".split()
)
TECHNICAL_TAG_RE = re.compile(r"^\[[^\]]+\]\s*")
SENTENCE_STARTERS = {
    "how",
    "what",
    "when",
    "where",
    "which",
    "who",
    "whom",
    "whose",
    "why",
    "is",
    "are",
    "was",
    "were",
    "do",
    "does",
    "did",
    "can",
    "could",
    "would",
    "should",
}
MANUAL_OVERRIDES = {
    "air-": {
        "meaning": "air 的构词形式：空气；航空；空中",
        "collocations": [
            {"phrase": "air quality", "meaning": "空气质量"},
            {"phrase": "air travel", "meaning": "航空旅行"},
        ],
    },
    "digital versatile disk": {
        "meaning": "数字多功能光盘（DVD）",
        "collocations": [
            {"phrase": "digital versatile disk", "meaning": "数字多功能光盘（DVD）"},
            {"phrase": "digital video disk", "meaning": "数字视频光盘（DVD）"},
        ],
    },
    "versatile compact disk": {
        "meaning": "多功能光盘（VCD）",
        "collocations": [
            {"phrase": "versatile compact disk", "meaning": "多功能光盘（VCD）"},
            {"phrase": "compact disc", "meaning": "光盘；激光唱片"},
        ],
    },
}


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--catalog",
        default=str(ROOT / "vocab" / "catalog.json"),
    )
    parser.add_argument(
        "--ecdict",
        default=str(Path(tempfile.gettempdir()) / "ecdict.csv"),
    )
    parser.add_argument(
        "--cache",
        default=str(Path(tempfile.gettempdir()) / "cipian-collocations-cache.json"),
    )
    parser.add_argument(
        "--output",
        default=str(ROOT / "personal" / "word-details.json"),
    )
    parser.add_argument(
        "--fetch-datamuse",
        action="store_true",
        help="Fetch Datamuse only for words still lacking three collocations.",
    )
    return parser.parse_args()


def normalize_key(value: str) -> str:
    return SPACE_RE.sub(" ", unicodedata.normalize("NFKC", value or "").strip().lower())


def accentless_key(value: str) -> str:
    normalized = unicodedata.normalize("NFKD", normalize_key(value))
    return "".join(char for char in normalized if not unicodedata.combining(char))


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def ensure_ecdict(path: Path) -> None:
    if path.exists():
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    print(f"downloading ECDICT to {path} ...")
    request = urllib.request.Request(
        ECDICT_URL,
        headers={"User-Agent": "cipian-wordbook/2.0"},
    )
    with urllib.request.urlopen(request, timeout=120) as response:
        path.write_bytes(response.read())
    actual = file_sha256(path)
    if actual != ECDICT_SHA256:
        raise SystemExit(
            f"ECDICT SHA-256 mismatch: {actual} != {ECDICT_SHA256}"
        )


def clean_meaning(value: str) -> str:
    normalized = (value or "").replace("\\n", "\n").replace("\r", "\n")
    lines: list[str] = []
    for raw in normalized.splitlines():
        line = SPACE_RE.sub(" ", raw).strip()
        if not line:
            continue
        line = TECHNICAL_TAG_RE.sub("", line)
        line = line.replace("a. ", "adj. ").replace("ad. ", "adv. ")
        line = line.replace("ә", "ə")
        if line.startswith("[网络]"):
            continue
        if line not in lines:
            lines.append(line)
    text = "；".join(lines)
    if len(text) > 300:
        text = text[:300].rsplit("；", 1)[0] or text[:300]
    return text.strip("； ")


def row_rank(row: dict[str, str]) -> int:
    values = []
    for column in ("frq", "bnc"):
        try:
            value = int(row.get(column) or 0)
        except ValueError:
            value = 0
        if value > 0:
            values.append(value)
    return min(values) if values else 60000


def load_ecdict(
    path: Path,
    wanted: set[str],
) -> tuple[dict[str, dict[str, str]], dict[str, int], dict[str, str], set[str]]:
    exact_rows: dict[str, dict[str, str]] = {}
    accentless_rows: dict[str, dict[str, str]] = {}
    unigram_ranks: dict[str, int] = {}
    meaningful_words: set[str] = set()
    wanted_accentless: dict[str, set[str]] = {}
    for word in wanted:
        wanted_accentless.setdefault(accentless_key(word), set()).add(word)

    with path.open(encoding="utf-8", newline="") as handle:
        for row in csv.DictReader(handle):
            raw = (row.get("word") or "").strip()
            key = normalize_key(raw)
            if not key:
                continue
            tokens = TOKEN_RE.findall(key.replace("-", " "))
            if len(tokens) == 1 and key not in unigram_ranks:
                unigram_ranks[key] = row_rank(row)
            if len(tokens) == 1 and clean_meaning(row.get("translation", "")):
                meaningful_words.add(key)
            if key in wanted:
                exact_rows.setdefault(key, row)
            plain_key = accentless_key(key)
            if plain_key in wanted_accentless:
                for wanted_word in wanted_accentless[plain_key]:
                    accentless_rows.setdefault(wanted_word, row)

    return exact_rows, accentless_rows, unigram_ranks, meaningful_words


def phrase_tokens(value: str) -> list[str]:
    return TOKEN_RE.findall(normalize_key(value).replace("-", " "))


def phrase_score(
    phrase: str,
    target: str,
    unigram_ranks: dict[str, int],
    raw_meaning: str = "",
) -> float:
    tokens = phrase_tokens(phrase)
    if len(tokens) < 2 or len(tokens) > 6:
        return 999
    if any(token in {"sb", "sth", "somebody", "something", "one's"} for token in tokens):
        return 999
    if any(token in BROKEN_TOKENS for token in tokens):
        return 999
    if "-" in phrase and any(
        token in STOPWORDS or len(token) <= 1 for token in tokens
    ):
        return 999
    if re.search(r"[.?!]", phrase):
        return 999
    if tokens[0] in SENTENCE_STARTERS and any(
        token in {"is", "are", "was", "were", "do", "does", "did", "can", "could", "would", "should"}
        for token in tokens[1:]
    ):
        return 999
    others = [token for token in tokens if token != target]
    if not others:
        return 999

    ranks = [unigram_ranks.get(token, 60000) for token in others]
    common = sum(math.log10(min(rank, 60000) + 10) for rank in ranks) / len(ranks)
    rare_penalty = sum(1.4 for rank in ranks if rank >= 45000)
    length_penalty = max(0, len(tokens) - 2) * 0.12
    prefix_penalty = 0.22 if tokens[0] in {"a", "an", "the", "to"} else 0
    technical_penalty = 0.9 if re.match(r"^\s*\[[^\]]+\]", raw_meaning or "") else 0
    return common + rare_penalty + length_penalty + prefix_penalty + technical_penalty


def collect_phrase_candidates(
    path: Path,
    wanted: set[str],
    unigram_ranks: dict[str, int],
) -> dict[str, list[tuple[float, str, str]]]:
    candidates: dict[str, list[tuple[float, str, str]]] = {
        word: [] for word in wanted
    }
    with path.open(encoding="utf-8", newline="") as handle:
        for row in csv.DictReader(handle):
            raw = (row.get("word") or "").strip()
            normalized = normalize_key(raw)
            if " " not in normalized and "-" not in normalized:
                continue
            tokens = phrase_tokens(normalized)
            if len(tokens) < 2 or len(tokens) > 6:
                continue
            targets = set(tokens) & wanted
            if not targets:
                continue
            display = SPACE_RE.sub(" ", raw).strip().lower()
            meaning = clean_meaning(row.get("translation", ""))
            if not meaning:
                continue
            for target in targets:
                if target == normalized:
                    continue
                score = phrase_score(
                    normalized,
                    target,
                    unigram_ranks,
                    row.get("translation", ""),
                )
                if score >= 999:
                    continue
                bucket = candidates[target]
                item = (-score, display, meaning)
                if len(bucket) < 8:
                    heapq.heappush(bucket, item)
                elif score < -bucket[0][0]:
                    heapq.heapreplace(bucket, item)
    return candidates


def request_json(url: str, attempts: int = 4) -> list[dict]:
    last_error: Exception | None = None
    for attempt in range(attempts):
        try:
            request = urllib.request.Request(
                url,
                headers={"User-Agent": "cipian-wordbook/2.0"},
            )
            with urllib.request.urlopen(request, timeout=20) as response:
                return json.load(response)
        except Exception as error:  # noqa: BLE001
            last_error = error
            time.sleep(0.35 * (attempt + 1))
    raise RuntimeError(str(last_error) if last_error else "request failed")


def fetch_datamuse(word: str) -> dict[str, list[dict]]:
    result: dict[str, list[dict]] = {}
    for relation in ("rel_bga", "rel_bgb"):
        query = urllib.parse.urlencode({relation: word, "max": 40})
        result[relation] = request_json(
            f"https://api.datamuse.com/words?{query}"
        )
    return result


def usable_datamuse_candidate(
    candidate: str,
    target: str,
    meaningful_words: set[str],
    unigram_ranks: dict[str, int],
) -> bool:
    candidate = normalize_key(candidate)
    if not candidate or candidate == target:
        return False
    tokens = phrase_tokens(candidate)
    if not tokens or len(tokens) > 3:
        return False
    if any(token in STOPWORDS or token in BROKEN_TOKENS for token in tokens):
        return False
    if any(token in GENERIC_VERBS or token in NUMBER_WORDS for token in tokens):
        return False
    if any(token in GENERIC_CANDIDATES for token in tokens):
        return False
    if any(token not in meaningful_words for token in tokens):
        return False
    if any(unigram_ranks.get(token, 60000) > 30000 for token in tokens):
        return False
    return True


def verb_only_meaning(meaning: str) -> bool:
    has_verb = bool(re.search(r"\b(?:vt|vi|v)\.", meaning))
    has_other = bool(re.search(r"\b(?:n|adj|adv|a|prep|conj)\.", meaning))
    return has_verb and not has_other


def add_datamuse_candidates(
    target: str,
    raw: dict[str, list[dict]],
    existing: list[dict],
    meaningful_words: set[str],
    unigram_ranks: dict[str, int],
    verb_only: bool = False,
) -> list[dict]:
    result = [dict(item) for item in existing]
    seen = {normalize_key(item["phrase"]) for item in result}

    def add(phrase: str) -> None:
        phrase = SPACE_RE.sub(" ", phrase).strip().lower()
        if not phrase or phrase in seen or len(result) >= 4:
            return
        seen.add(phrase)
        result.append({"phrase": phrase, "meaning": "", "source": "datamuse"})

    relations = ("rel_bga",) if verb_only else ("rel_bga", "rel_bgb")
    for relation in relations:
        for item in raw.get(relation, []):
            candidate = normalize_key(item.get("word", ""))
            if not usable_datamuse_candidate(
                candidate, target, meaningful_words, unigram_ranks
            ):
                continue
            phrase = (
                f"{target} {candidate}"
                if relation == "rel_bga"
                else f"{candidate} {target}"
            )
            add(phrase)
            if len(result) >= 4:
                return result
    return result


def main() -> int:
    args = parse_args()
    catalog_path = Path(args.catalog)
    catalog_bytes = catalog_path.read_bytes()
    catalog = json.loads(catalog_bytes.decode("utf-8"))
    catalog_words = catalog.get("words")
    if not isinstance(catalog_words, list) or len(catalog_words) != 6830:
        raise SystemExit(
            f"catalog words must be 6830, got {len(catalog_words or [])}"
        )

    ordered_words = [
        (normalize_key(item.get("key", "")), str(item.get("word", "")))
        for item in catalog_words
    ]
    wanted = {key for key, _ in ordered_words if key}
    if len(wanted) != 6830:
        raise SystemExit(f"catalog keys must be unique, got {len(wanted)}")

    ecdict_path = Path(args.ecdict)
    ensure_ecdict(ecdict_path)
    exact_rows, accentless_rows, unigram_ranks, meaningful_words = load_ecdict(
        ecdict_path, wanted
    )
    phrase_candidates = collect_phrase_candidates(
        ecdict_path, wanted, unigram_ranks
    )

    cache_path = Path(args.cache)
    cache: dict[str, dict] = {}
    if cache_path.exists():
        try:
            cache = json.loads(cache_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            cache = {}

    pending = [
        key
        for key in wanted
        if key not in cache and len(phrase_candidates.get(key, [])) < 3
    ]
    if args.fetch_datamuse and pending:
        print(f"fetching Datamuse for {len(pending)} words ...")
        failed: list[str] = []
        with ThreadPoolExecutor(max_workers=8) as executor:
            futures = {
                executor.submit(fetch_datamuse, key): key for key in pending
            }
            for future in as_completed(futures):
                key = futures[future]
                try:
                    cache[key] = future.result()
                except Exception as error:  # noqa: BLE001
                    failed.append(f"{key}: {error}")
        cache_path.write_text(
            json.dumps(cache, ensure_ascii=False, sort_keys=True),
            encoding="utf-8",
        )
        if failed:
            print("Datamuse failures:", len(failed), failed[:5])

    details: dict[str, dict] = {}
    missing_rows: list[str] = []
    for key, display_word in ordered_words:
        if not key:
            continue
        row = exact_rows.get(key) or accentless_rows.get(accentless_key(key))
        override = MANUAL_OVERRIDES.get(key, {})
        meaning = clean_meaning(row.get("translation", "")) if row else ""
        if not meaning:
            meaning = str(override.get("meaning", "")).strip()
        if not meaning:
            missing_rows.append(key)
            meaning = "释义暂缺"

        ecdict_collocations = []
        for negative_score, phrase, collocation_meaning in sorted(
            phrase_candidates.get(key, []),
            key=lambda item: item[0],
            reverse=True,
        ):
            if negative_score >= 999:
                continue
            ecdict_collocations.append(
                {
                    "phrase": phrase,
                    "meaning": collocation_meaning,
                    "source": "ecdict",
                }
            )
            if len(ecdict_collocations) >= 4:
                break

        for item in override.get("collocations", []):
            if len(ecdict_collocations) >= 4:
                break
            phrase = SPACE_RE.sub(" ", str(item.get("phrase", ""))).strip()
            if phrase and all(
                existing["phrase"].lower() != phrase.lower()
                for existing in ecdict_collocations
            ):
                ecdict_collocations.append(
                    {
                        "phrase": phrase,
                        "meaning": str(item.get("meaning", "")).strip(),
                        "source": "curated",
                    }
                )

        datamuse_collocations = add_datamuse_candidates(
            key,
            cache.get(key, {}),
            [],
            meaningful_words,
            unigram_ranks,
            verb_only=verb_only_meaning(meaning),
        )
        collocations = (
            datamuse_collocations
            if len(datamuse_collocations) >= 2
            else []
        )
        seen_phrases = {
            normalize_key(item["phrase"]) for item in collocations
        }
        for item in ecdict_collocations + datamuse_collocations:
            phrase_key = normalize_key(item["phrase"])
            if phrase_key in seen_phrases:
                continue
            seen_phrases.add(phrase_key)
            collocations.append(item)
            if len(collocations) >= 4:
                break
        collocations = collocations[:4]

        details[key] = {
            "word": display_word,
            "phonetic": (
                SPACE_RE.sub(" ", str(row.get("phonetic", ""))).strip().replace("ә", "ə")
                if row
                else ""
            ),
            "meaning": meaning,
            "collocations": collocations,
        }

    filled_datamuse = sum(
        1
        for detail in details.values()
        if any(item["source"] == "datamuse" for item in detail["collocations"])
    )

    collocation_words = sum(
        1 for detail in details.values() if detail["collocations"]
    )
    total_collocations = sum(
        len(detail["collocations"]) for detail in details.values()
    )
    output = {
        "schema": 1,
        "id": "cipian-catalog-details-20261205-v1",
        "catalogSha256": hashlib.sha256(catalog_bytes).hexdigest(),
        "wordCount": len(details),
        "definitionCount": sum(
            1 for detail in details.values() if detail["meaning"] != "释义暂缺"
        ),
        "collocationWordCount": collocation_words,
        "collocationCount": total_collocations,
        "sources": {
            "definitions": {
                "name": "ECDICT",
                "license": "MIT",
                "url": "https://github.com/skywind3000/ECDICT",
                "sha256": ECDICT_SHA256,
            },
            "collocations": {
                "name": "ECDICT phrases + Datamuse fallback",
                "url": "https://www.datamuse.com/api/",
            },
        },
        "words": details,
    }

    output_path = Path(args.output)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(
        json.dumps(output, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
        newline="\n",
    )
    print(
        json.dumps(
            {
                "status": "PASS" if not missing_rows else "PARTIAL",
                "words": len(details),
                "definitions": output["definitionCount"],
                "collocationWords": collocation_words,
                "collocations": total_collocations,
                "datamuseFilled": filled_datamuse,
                "missingDefinitionKeys": missing_rows,
                "output": str(output_path),
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    return 0 if not missing_rows else 1


if __name__ == "__main__":
    raise SystemExit(main())
