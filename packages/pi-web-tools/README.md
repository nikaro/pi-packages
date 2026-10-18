# pi-web-tools

Two Pi tools for the web: `web_search` and `web_fetch`.

## web_search

Searches [DuckDuckGo Lite](https://lite.duckduckgo.com/lite/) and returns a
numbered list of results with title, URL, and snippet.

- `query` (required) — search query
- `maxResults` (1–20, default 10)

Requests rotate randomized browser headers, and consecutive searches are spaced
by a random 0.5–2 s to reduce rate-limiting. If DuckDuckGo serves a bot
challenge, the tool reports it instead of returning empty results.

## web_fetch

Fetches a URL and converts the HTML to Markdown with
[turndown](https://github.com/mixmark-io/turndown) (parsed by
[linkedom](https://github.com/WebReflection/linkedom)).

- `url` (required) — URL to fetch
- `includeSelector` — CSS selector; only matching elements are kept
- `excludeSelector` — CSS selector; matching elements are removed
- `userAgent` — custom `User-Agent` header, for sites that block default clients
- `pluginTable` / `pluginStrikethrough` — enable the corresponding turndown GFM
  plugins (both off by default)
- `strongDelimiter` — `**` (default) or `__`

Oversized output is truncated head-first (Pi's standard limits) with the full
result saved to a temp file, like the built-in bash tool. Responses larger than
5 MB are refused outright, and both tools time out after 30 s. Non-HTML
responses are rejected.

## Limitations

- No JavaScript execution: only the initial HTML is fetched, so SPA pages may
  come back empty or incomplete.
- Sites behind Cloudflare or similar bot protection may serve challenge pages.
- Only public pages; no authentication.
