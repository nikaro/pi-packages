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

Behaviour:

- GitHub `blob` and GitLab `/-/blob/` URLs (including self-hosted GitLab and
  nested groups) are rewritten to their raw-content equivalent before fetching,
  returning the file itself instead of a page full of site chrome.
- Responses with a text content type (`text/*`, JSON, XML, YAML) are returned
  directly: Markdown as-is, the rest in a fenced code block.
- `script`, `style`, `noscript`, `template`, `iframe`, and `svg` elements are
  always stripped before conversion.
- Known-site extraction rules apply default selectors when the caller does not
  pass their own: Wikipedia (`#mw-content-text`), MDN (`#content`), and PyPI
  project pages (`#content`). Caller-provided selectors always win.
- A default product user-agent (`pi-web-fetch/…`) is sent when none is
  specified; bot-protection challenge pages (Cloudflare) are detected and
  reported as an error instead of being converted to junk markdown.

Oversized output is truncated head-first (Pi's standard limits) with the full
result saved to a temp file, like the built-in bash tool. Responses larger than
5 MB are refused outright, and both tools time out after 30 s. Binary responses
(images, archives, …) are rejected.

## Limitations

- No JavaScript execution: only the initial HTML is fetched, so SPA pages may
  come back empty or incomplete.
- Sites behind Cloudflare or similar bot protection serve challenge pages that
  require JavaScript execution; these are detected and reported as an error, but
  the content itself cannot be fetched.
- Only public pages; no authentication.
