/**
 * Browser path: Playwright Firefox renders JavaScript-heavy pages and passes
 * bot challenges that plain HTTP cannot.
 */
import { spawn } from "node:child_process";
import { access, mkdtemp, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { firefox, type BrowserContext, type Page } from "playwright-core";
import { isBotChallenge } from "./challenge.ts";

const IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_RENDER_TIMEOUT_MS = 30_000;
const CHALLENGE_POLL_MS = 500;
const NETWORK_IDLE_CAP_MS = 5000;
const SETTLE_MS = 1000;

function getProfilePath(): string {
  return join(process.env.HOME ?? "/tmp", ".pi/agent/web-tools-profile");
}

async function isPidAlive(pid: number): Promise<boolean> {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Whether the profile directory is locked by a live Firefox process. */
async function profileLocked(profilePath: string): Promise<boolean> {
  async function readPidLock(name: string): Promise<boolean> {
    const { readFile } = await import("node:fs/promises");
    const pid = Number.parseInt((await readFile(join(profilePath, name), "utf8")).trim(), 10);
    return Number.isFinite(pid) && (await isPidAlive(pid));
  }

  for (const lockName of ["lock", "parent.lock", ".parentlock"]) {
    try {
      if (await readPidLock(lockName)) return true;
    } catch {
      // try next
    }
  }
  return false;
}

function envFlag(name: string): boolean {
  const v = process.env[name];
  return v === "1" || v === "true";
}

function getPlaywrightCli(): string {
  for (const pkg of ["playwright-core", "playwright"]) {
    try {
      const require = createRequire(import.meta.url);
      return join(dirname(require.resolve(`${pkg}/package.json`)), "cli.js");
    } catch {
      // try next
    }
  }
  throw new Error(
    "Playwright CLI not found. Install browsers manually: npx playwright-core install firefox",
  );
}

/** Install the Playwright Firefox build if it is missing. */
function installFirefox(): Promise<void> {
  return new Promise((resolve, reject) => {
    let cli: string;
    try {
      cli = getPlaywrightCli();
    } catch (err) {
      reject(err);
      return;
    }

    const child = spawn(process.execPath, [cli, "install", "firefox"], {
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
    });

    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (d) => {
      stdout += String(d);
    });
    child.stderr?.on("data", (d) => {
      stderr += String(d);
    });

    child.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(
          new Error(
            `Playwright install exited with code ${code}.\nstdout: ${stdout.slice(0, 1000)}\nstderr: ${stderr.slice(0, 1000)}`,
          ),
        );
      }
    });
    child.on("error", (err) => {
      reject(new Error(`Failed to run Playwright install: ${err.message}`));
    });
  });
}

async function ensureFirefoxInstalled(): Promise<void> {
  try {
    await access(firefox.executablePath());
  } catch {
    await installFirefox();
  }
}

export interface RenderOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  waitForSelector?: string;
  screenshot?: boolean;
}

export interface RenderResult {
  html: string;
  url: string;
  title: string;
  screenshotPng?: Buffer;
}

export class WebBrowser {
  private context?: BrowserContext;
  private page?: Page;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private warnedEphemeral = false;
  private launching?: Promise<BrowserContext>;

  private resetIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.close(), IDLE_TIMEOUT_MS);
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
  }

  private async doLaunch(): Promise<BrowserContext> {
    await ensureFirefoxInstalled();

    const profilePath = getProfilePath();
    const headed = envFlag("PI_WEB_TOOLS_HEADED");
    const channel = process.env.PI_WEB_TOOLS_CHANNEL || undefined;

    const locked = await profileLocked(profilePath);
    if (locked) {
      if (!this.warnedEphemeral) {
        console.warn(`[pi-web-tools] Profile locked by another process; using ephemeral context.`);
        this.warnedEphemeral = true;
      }
      this.context = await firefox.launchPersistentContext("", {
        headless: !headed,
        channel,
      });
    } else {
      this.context = await firefox.launchPersistentContext(profilePath, {
        headless: !headed,
        channel,
      });
    }

    this.page = await this.context.newPage();
    this.resetIdleTimer();
    return this.context;
  }

  /** Launch Firefox lazily. */
  async launch(): Promise<BrowserContext> {
    if (this.context) return this.context;
    if (!this.launching) {
      this.launching = this.doLaunch();
    }
    try {
      return await this.launching;
    } finally {
      this.launching = undefined;
    }
  }

  /** Close the browser and clear resources. */
  async close(): Promise<void> {
    this.clearIdleTimer();
    try {
      await this.context?.close();
    } catch {
      // ignore
    }
    this.context = undefined;
    this.page = undefined;
    this.launching = undefined;
  }

  /**
   * Navigate to `url`, wait for challenges to clear, then settle.
   * Throws when a challenge is still present at timeout.
   */
  async render(url: string, options: RenderOptions = {}): Promise<RenderResult> {
    await this.launch();
    const page = this.page!;
    this.clearIdleTimer();

    const timeout = options.timeoutMs ?? DEFAULT_RENDER_TIMEOUT_MS;
    const deadline = Date.now() + timeout;

    const navigate = page.goto(url, { timeout, waitUntil: "domcontentloaded" });
    if (options.signal) {
      options.signal.throwIfAborted();
      options.signal.addEventListener("abort", () =>
        page.mainFrame().evaluate("() => window.stop()"),
      );
    }
    await navigate;

    // Poll until challenge clears or timeout.
    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;

      const html = await page.content();
      if (!isBotChallenge(html)) break;

      await page.waitForTimeout(Math.min(CHALLENGE_POLL_MS, remaining));
      if (options.signal?.aborted) throw new Error("Aborted");
    }

    const html = await page.content();
    if (isBotChallenge(html)) {
      // Still challenged: save screenshot if requested, then throw.
      let screenshotPath: string | undefined;
      if (options.screenshot) {
        const png = await page.screenshot({ type: "png", fullPage: false });
        const dir = await mkdtemp(join(tmpdir(), "pi-web-tools-"));
        screenshotPath = join(dir, "challenge.png");
        await writeFile(screenshotPath, png);
      }
      const err = new Error(
        screenshotPath
          ? `Page still shows a bot challenge after ${timeout} ms. Screenshot saved to: ${screenshotPath}`
          : `Page still shows a bot challenge after ${timeout} ms.`,
      );
      if (screenshotPath)
        (err as Error & { screenshotPath?: string }).screenshotPath = screenshotPath;
      throw err;
    }

    if (options.waitForSelector) {
      await page.waitForSelector(options.waitForSelector, {
        timeout: Math.max(deadline - Date.now(), 1000),
      });
    }

    // Wait for network idle up to a cap, then settle.
    try {
      await page.waitForLoadState("networkidle", { timeout: NETWORK_IDLE_CAP_MS });
    } catch {
      // ignore timeout
    }
    await page.waitForTimeout(SETTLE_MS);

    const result: RenderResult = {
      html,
      url: page.url(),
      title: await page.title(),
    };

    if (options.screenshot) {
      result.screenshotPng = await page.screenshot({ type: "png", fullPage: false });
    }

    this.resetIdleTimer();
    return result;
  }
}
