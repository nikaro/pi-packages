# pi-web-tools

Two Pi tools for the web: `web_search` and `web_fetch`.

Both try [Exa](https://exa.ai) first (via its hosted MCP server, vendored and
trimmed from [pi-exa](https://github.com/junnjiee/pi-exa)) and fall back to a
local implementation when Exa is rate-limited or unreachable. The provider
actually used is shown in the tool result. Set `EXA_API_KEY` for higher Exa
limits; the anonymous tier (about 1000 requests/month) works without a key.

## web_search

Searches Exa (semantic search returning clean highlights) and returns the
results as a Markdown list. On Exa failure it falls back to
[DuckDuckGo Lite](https://lite.duckduckgo.com/lite/), returning a numbered list
of results with title, URL, and snippet.

- `query` (required) — search query
- `maxResults` (1–20, default 10)

The DuckDuckGo fallback rotates randomized browser headers, and consecutive
searches are spaced by a random 0.5–2 s to reduce rate-limiting. If DuckDuckGo
serves a bot challenge, the tool reports it instead of returning empty results.

## web_fetch

Plain fetches go through Exa (`web_fetch_exa`), which returns the page's full
content as clean Markdown. Fetches with custom `includeSelector`,
`excludeSelector`, `userAgent`, or turndown plugin options always use the local
fetcher, as does any fetch when Exa fails. The local fetcher converts HTML to
Markdown with [turndown](https://github.com/mixmark-io/turndown) (parsed by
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

- No JavaScript execution in the local fetcher: only the initial HTML is
  fetched, so SPA pages may come back empty or incomplete.
- Sites behind Cloudflare or similar bot protection serve challenge pages that
  require JavaScript execution; these are detected and reported as an error, but
  the content itself cannot be fetched locally.
- Only public pages; no authentication.
- Exa's anonymous tier is rate-limited; when it trips, the tools transparently
  fall back to the local implementations.
