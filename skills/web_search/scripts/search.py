#!/usr/bin/env python3
"""Search DuckDuckGo Lite and return results as Markdown.

Replicates the randomized-header / rate-limit-aware scraping approach
from charmbracelet/crush, using only the Python standard library.
"""

import argparse
import gzip
import html
import html.parser
import http.client
import random
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass

# Randomized browser fingerprints — same strategy as crush.
_USER_AGENTS = [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
]

_ACCEPT_LANGUAGES = [
    "en-US,en;q=0.9",
    "en-US,en;q=0.9,es;q=0.8",
    "en-GB,en;q=0.9,en-US;q=0.8",
    "en-US,en;q=0.5",
    "en-CA,en;q=0.9,en-US;q=0.8",
]

# Substrings found in DDG Lite's bot-detection page.
_ANOMALY_MARKERS = [
    "anomaly-modal",
    "/anomaly.js",
    "Unfortunately, bots use DuckDuckGo too",
]

# Minimum delay between consecutive searches to reduce rate-limit risk.
_MIN_GAP_MS = 500
_MAX_GAP_MS = 2000

_last_search_time: float = 0.0


@dataclass
class SearchResult:
    position: int
    title: str
    link: str
    snippet: str


def _maybe_delay() -> None:
    """Sleep if too little time has passed since the last search."""
    global _last_search_time
    gap = random.randint(_MIN_GAP_MS, _MAX_GAP_MS) / 1000.0
    elapsed = time.monotonic() - _last_search_time
    if elapsed < gap:
        time.sleep(gap - elapsed)
    _last_search_time = time.monotonic()


def _build_request(query: str) -> urllib.request.Request:
    """Build a DDG Lite request with randomized browser headers."""
    url = "https://lite.duckduckgo.com/lite/?q=" + urllib.parse.quote_plus(query)
    req = urllib.request.Request(url, method="GET")

    req.add_header("User-Agent", random.choice(_USER_AGENTS))
    req.add_header(
        "Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
    )
    req.add_header("Accept-Language", random.choice(_ACCEPT_LANGUAGES))
    req.add_header("Accept-Encoding", "gzip")
    req.add_header("Connection", "keep-alive")
    req.add_header("Upgrade-Insecure-Requests", "1")
    req.add_header("Sec-Fetch-Dest", "document")
    req.add_header("Sec-Fetch-Mode", "navigate")
    req.add_header("Sec-Fetch-Site", "none")
    req.add_header("Sec-Fetch-User", "?1")
    req.add_header("Cache-Control", "max-age=0")
    if random.randint(0, 1):
        req.add_header("DNT", "1")

    return req


def _clean_ddg_url(raw: str) -> str:
    """Extract the real URL from a DuckDuckGo redirect wrapper."""
    if raw.startswith("//duckduckgo.com/l/?uddg="):
        parts = raw.split("uddg=", 1)
        if len(parts) == 2:
            encoded = parts[1].split("&", 1)[0]
            try:
                return urllib.parse.unquote(encoded)
            except (ValueError, KeyError):
                pass
    return raw


class _DdgLiteParser(html.parser.HTMLParser):
    """Parse DDG Lite result pages into SearchResult objects."""

    def __init__(self, max_results: int) -> None:
        super().__init__()
        self.max_results = max_results
        self.results: list[SearchResult] = []
        self._current: SearchResult | None = None
        self._capture_text = False
        self._text_buffer: str = ""
        self._in_result_link = False
        self._in_result_snippet = False

    def _commit_current(self) -> None:
        """Push the in-progress result onto the list if it has a link."""
        if self._current and self._current.link:
            self._current.position = len(self.results) + 1
            self.results.append(self._current)
        self._current = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        """Capture link hrefs and start text capture for titles/snippets."""
        attr_map = {k: v or "" for k, v in attrs}
        classes = attr_map.get("class", "").split()

        if tag == "a" and "result-link" in classes:
            self._commit_current()
            self._current = SearchResult(position=0, title="", link="", snippet="")
            self._current.link = _clean_ddg_url(attr_map.get("href", ""))
            self._in_result_link = True
            self._capture_text = True
            self._text_buffer = ""
        elif tag == "td" and "result-snippet" in classes and self._current is not None:
            self._in_result_snippet = True
            self._capture_text = True
            self._text_buffer = ""

    def handle_endtag(self, tag: str) -> None:
        """Store captured text as title or snippet when tags close."""
        if not self._capture_text:
            return

        text = self._text_buffer.strip()

        if self._in_result_link and tag == "a":
            self._current = self._current or SearchResult(
                position=0, title="", link="", snippet=""
            )
            self._current.title = text
            self._in_result_link = False
            self._capture_text = False
            self._text_buffer = ""
        elif self._in_result_snippet and tag == "td":
            if self._current is not None:
                self._current.snippet = text
            self._in_result_snippet = False
            self._capture_text = False
            self._text_buffer = ""

        if len(self.results) >= self.max_results:
            return

    def handle_data(self, data: str) -> None:
        """Accumulate text when inside a target element."""
        if self._capture_text:
            self._text_buffer += data

    def handle_entityref(self, name: str) -> None:
        """Decode named HTML entities while capturing."""
        if self._capture_text:
            self._text_buffer += html.unescape(f"&{name};")

    def handle_charref(self, name: str) -> None:
        """Decode numeric HTML character references while capturing."""
        if self._capture_text:
            self._text_buffer += html.unescape(f"&#{name};")

    def finalize(self) -> list[SearchResult]:
        """Commit any pending result and return the collected list."""
        self._commit_current()
        return self.results[: self.max_results]


def _read_response(resp) -> bytes:
    """Read response body, handling gzip and chunked/incomplete responses."""
    data = resp.read()
    if resp.headers.get("Content-Encoding") == "gzip":
        data = gzip.decompress(data)
    return data


def search(query: str, max_results: int = 10) -> list[SearchResult]:
    """Search DuckDuckGo Lite and return parsed results."""
    if not query:
        raise ValueError("query is required")

    max_results = max(1, min(max_results, 20))
    _maybe_delay()

    req = _build_request(query)

    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            if resp.status == 202:
                raise RuntimeError(
                    "DuckDuckGo is rate-limiting this machine. "
                    "Wait a few minutes before retrying."
                )
            if resp.status != 200:
                raise RuntimeError(f"Search failed with status code: {resp.status}")
            body = _read_response(resp)
    except urllib.error.HTTPError as exc:
        if exc.code == 202:
            raise RuntimeError(
                "DuckDuckGo is rate-limiting this machine. "
                "Wait a few minutes before retrying.",
            ) from exc
        raise RuntimeError(f"Search failed with status code: {exc.code}") from exc
    except http.client.IncompleteRead as exc:
        body = exc.partial

    content = body.decode("utf-8", errors="replace")
    for marker in _ANOMALY_MARKERS:
        if marker in content:
            raise RuntimeError(
                "DuckDuckGo is rate-limiting this machine. "
                "Wait a few minutes before retrying.",
            ) from None

    parser = _DdgLiteParser(max_results)
    parser.feed(content)
    return parser.finalize()


def format_results(results: list[SearchResult]) -> str:
    """Format a list of search results as human-readable Markdown."""
    if not results:
        return "No results found."
    lines = [f"Found {len(results)} search result(s):\n"]
    for r in results:
        lines.append(f"{r.position}. {r.title}")
        lines.append(f"   URL: {r.link}")
        lines.append(f"   Summary: {r.snippet}\n")
    return "\n".join(lines)


def main() -> None:
    """CLI entry point."""
    parser = argparse.ArgumentParser(description="Search DuckDuckGo Lite")
    parser.add_argument("query", help="Search query")
    parser.add_argument(
        "--max-results",
        "-n",
        type=int,
        default=10,
        help="Max results (1-20, default: 10)",
    )
    args = parser.parse_args()

    try:
        results = search(args.query, args.max_results)
        print(format_results(results))
    except RuntimeError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
