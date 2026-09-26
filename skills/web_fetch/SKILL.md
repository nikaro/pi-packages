---
name: web-fetch
description: |-
  Fetch web pages from URLs and convert them to clean Markdown. Use when the
  user asks to fetch, download, read, or extract content from a website, web
  page, or URL. Also use when converting HTML to Markdown or when scraping web
  content.
compatibility: Requires curl and html2markdown (github.com/JohannesKaufmann/html-to-markdown) to be installed.
---

# web-fetch

Fetch web pages via HTTP(S) and convert the HTML response to clean Markdown
using `curl` and `html2markdown`.

## Basic usage

```bash
curl --no-progress-meter --location "<URL>" | html2markdown
```

Always use `--location`/`-L` to follow redirects.

> **Run fetches in a subagent.** Large page output bloats the main context.
> Spawn a subagent for the fetch, let it return a concise summary, and keep the
> parent context free for reasoning.

## Working with bloated sites

Modern websites are bloated with nav bars, sidebars, ads, and trackers. Use CSS
selectors to extract only what matters.

### Common selector patterns

| Site type     | What works                                                                                  |
| ------------- | ------------------------------------------------------------------------------------------- |
| News articles | `--include-selector="article"`                                                              |
| Wikipedia     | `--include-selector="#mw-content-text" --exclude-selector=".navbox,.infobox,.sidebar"`      |
| Generic blogs | `--include-selector="main, article, .post, .content"`                                       |
| Docs sites    | `--include-selector="main, .doc-content, article" --exclude-selector="nav, .toc, .sidebar"` |

### Example: Wikipedia article

```bash
curl --no-progress-meter --location "https://en.wikipedia.org/wiki/Counter-Strike_2" \
  | html2markdown --include-selector="#mw-content-text" --exclude-selector=".navbox,.infobox,.sidebar"
```

### Example: News article

```bash
curl --no-progress-meter --location "https://www.bbc.com/news/articles/c62l8g8qlr0ko" \
  | html2markdown --include-selector="article"
```

## Options

### `--domain "https://example.com"`

Convert relative links/images to absolute URLs:

```bash
curl --no-progress-meter --location "https://example.com/page" \
  | html2markdown --domain="https://example.com"
```

### `--include-selector "article"`

Only include matching elements (CSS selector). If the selector matches nothing,
output is empty — try a broader selector.

### `--exclude-selector ".ad, .sidebar"`

Exclude matching elements:

```bash
curl --no-progress-meter --location "https://example.com" \
  | html2markdown --exclude-selector=".ad, nav, footer, .cookie-banner"
```

### `--plugin-table`

Enable table conversion (disabled by default). Tables with images inside cells
may render messily.

```bash
curl --no-progress-meter --location "https://example.com" \
  | html2markdown --plugin-table
```

### `--plugin-strikethrough`

Convert `<s>`, `<del>`, `<strike>` to `~~text~~`.

### `--opt-strong-delimiter "__"`

Use underscores for bold instead of asterisks.

## Tips

- **If output is empty or just nav bars**: The site likely needs a more specific
  include-selector. Inspect the HTML classes/IDs or try `article`, `main`,
  `#content`, or `.content`.
- **If the site blocks curl**: Add a browser-like User-Agent header:

  ```bash
  curl -H "User-Agent: Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36" \
    --location "https://example.com" | html2markdown
  ```

- **Long output**: Pipe through `head -c 50000` before html2markdown if only the
  beginning is needed.
- **Tables with images**: Wikipedia tables with flag icons often render with
  image markdown inline. Consider excluding them or cleaning up after
  conversion.

## Limitations

- **JavaScript-heavy sites / SPAs**: `curl` fetches the initial HTML only. Sites
  that render content with JavaScript may return incomplete or empty HTML. This
  tool cannot execute JavaScript.
- **Cloudflare / bot protection**: Sites behind Cloudflare, DataDome, or similar
  protections may return challenge pages instead of real content. A User-Agent
  header sometimes helps; often it does not.
- **Binary/non-HTML responses**: If the server returns a PDF, image, or other
  binary, `html2markdown` will produce garbage. Check `Content-Type` first if
  uncertain.
- **Login-required content**: Not supported. Only public pages are accessible.

## HTML safety note

The generated Markdown is clean text, but if you later convert it back to HTML
for display, sanitize it first. `html2markdown` preserves links, images, and
code blocks as-is; malicious content could survive round-trips.
