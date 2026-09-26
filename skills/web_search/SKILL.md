---
name: web-search
description: |-
  Search the web using DuckDuckGo Lite and return results as a clean Markdown
  list. Use when the user asks to search, look up, find information, or discover
  URLs on the internet. Also use when the user wants to find documentation,
  tutorials, news, or verify facts online.
compatibility: Requires Python 3. No external dependencies; uses only the standard library.
---

# web-search

Search the web via DuckDuckGo Lite and return a numbered list of results with
title, URL, and summary.

## Basic usage

```bash
python3 web_search/scripts/search.py "<query>"
```

```bash
python3 web_search/scripts/search.py "python list comprehension" -n 5
```

> **Run searches in a subagent.** Search result lists quickly eat context
> tokens. Spawn a subagent for the lookup, let it return a curated shortlist or
> summary, and keep the parent context uncluttered for reasoning.

## How it works

The script sends randomized browser headers (rotating User-Agent,
Accept-Language, Sec-Fetch*, etc.) to DuckDuckGo Lite, then parses the result
HTML using Python's standard library `html.parser`. It extracts:

- **Title** — from the result link text
- **URL** — cleaned from DDG's redirect wrapper (`//duckduckgo.com/l/?uddg=...`)
- **Snippet** — from the result description

Rate-limit detection is built in: if DDG serves a bot challenge page, the script
reports it clearly instead of returning empty results.

## Options

### `--max-results` / `-n`

Number of results to return (1–20, default: 10):

```bash
python3 web_search/scripts/search.py "rust async await" -n 5
```

## Output format

```text
Found 3 search result(s):

1. Python - List Comprehension - W3Schools
   URL: https://www.w3schools.com/python/python_lists_comprehension.asp
   Summary: Learn how to create a new list based on the values of an existing list ...

2. List Comprehension in Python - GeeksforGeeks
   URL: https://www.geeksforgeeks.org/python/python-list-comprehension/
   Summary: List comprehension is a concise way to create new lists ...
```

## Limitations

- **Rate limiting**: DuckDuckGo may throttle repeated searches from the same IP.
  The script adds a random 0.5–2s delay between searches and rotates headers,
  but if throttled, wait a few minutes.
- **No JavaScript**: Results are from the initial HTML only. Pages that require
  JS to render content in search results are not supported.
- **Language/region**: Results follow DDG Lite's defaults (typically US
  English).
- **Result quality**: DDG Lite is simpler than regular DDG — some queries may
  return fewer or less relevant results than the main site.

## Pairing with web-fetch

Use `web_search` to find relevant URLs, then pipe the best result into
`web_fetch` to read the full page content:

```bash
# Search for the docs
python3 web_search/scripts/search.py "rust tokio select macro" -n 3

# Fetch the most promising result
python3 web_search/scripts/search.py "rust tokio select macro" -n 1 | grep "URL:" | head -1 | awk '{print $2}' | xargs -I{} sh -c 'curl --no-progress-meter -L "{}" | html2markdown'
```
