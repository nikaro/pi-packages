# pi-web-tools

Fetch web pages and search the web as Pi tools, with a Firefox fallback for
JavaScript and bot challenges.

## Tools

- **`web_fetch`** — fetch a URL and return its content as Markdown. When the
  page is blocked by bot protection (Anubis, Cloudflare) or is a JavaScript
  shell, the tool re-fetches it in a headless Firefox so the challenge can
  complete.
- **`web_search`** — search DuckDuckGo and return a numbered Markdown list of
  results (title, URL, snippet).
- **`session_shutdown`** — close the Firefox browser and free its resources.

## Install

Install the monorepo root as usual:

```bash
pi install npm:@nka/pi-packages
```

The first time you (or any machine) use `web_fetch` or `web_search`, Playwright
downloads its Firefox build (~70 MB). There is no automatic post-install; the
download happens on first use:

```bash
# One-time download, run manually or let the first tool call trigger it.
cd ~/.pi/agent/packages/npm--at--nka--slash--pi-packages
node -e "require('playwright-core').firefox.launch()" && node -e "process.exit(0)"
```

## Privacy

The browser uses a dedicated profile at `~/.pi/agent/web-tools-profile/`. It is
isolated from your personal Firefox profile: no cookies, bookmarks, or history
are shared. Cookies set by challenge pages persist in the agent profile so that
later fetches may bypass repeat challenges.

## Environment variables

| Variable                           | Effect                                                                    |
| ---------------------------------- | ------------------------------------------------------------------------- |
| `PI_WEB_TOOLS_HEADED=1`            | Show the Firefox window (useful to clear a Cloudflare challenge by hand). |
| `PI_WEB_TOOLS_CHANNEL=moz-firefox` | Use the system Firefox instead of Playwright's build. Experimental.       |

## Permission gate

Because `web_fetch` and `web_search` contact external hosts, it is recommended
to keep them behind a permission gate. The tools respect the standard
`pi-permission-gate` rules.

## Limitations

- Cloudflare is best-effort. Headless Firefox may fail the managed challenge;
  use `PI_WEB_TOOLS_HEADED=1` once to clear it manually, after which the
  persistent profile usually allows headless fetches.
- DuckDuckGo is the only search engine; adding a second engine would require
  selection configuration.
- PDF and other binary content are not supported.
