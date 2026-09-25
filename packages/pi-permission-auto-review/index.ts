import type { Api, Model } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { doAuthorize } from "./review.ts";
import type { AuthorizerLog, AuthorizerVerdict, PromptPermissionDetails } from "./types.ts";

const PERMISSION_GATE_READY = "permission-gate:ready";
const DEBUG = process.env.PI_PERMISSION_DEBUG === "1" || process.env.PI_PERMISSION_DEBUG === "true";
function arLog(...args: unknown[]): void {
  if (!DEBUG) return;
  const ts = new Date().toISOString();
  const line = `[${ts}] [auto-review] ${args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")}\n`;
  try {
    const { appendFileSync, chmodSync, mkdirSync } = require("node:fs");
    const { resolve } = require("node:path");
    const dir = resolve(process.env.HOME ?? "/tmp", ".pi/agent/logs");
    mkdirSync(dir, { recursive: true });
    const logPath = resolve(dir, "permission-debug.log");
    appendFileSync(logPath, line);
    try {
      chmodSync(logPath, 0o600);
    } catch {
      // best effort
    }
  } catch {
    console.error("[auto-review]", ...args);
  }
}

export default function createBashAutoReviewExtension(pi: ExtensionAPI): void {
  let model: Model<Api> | undefined;
  let extensionCtx: ExtensionContext | undefined;
  let latestUserMessage = "";
  let dispose: (() => void) | undefined;

  pi.on("session_start", (_event, ctx) => {
    arLog("session_start");
    dispose?.();
    dispose = undefined;
    model = ctx.model;
    extensionCtx = ctx;
    latestUserMessage = "";
  });

  pi.on("model_select", (event) => {
    model = event.model;
  });

  pi.on("input", (event) => {
    latestUserMessage = event.text;
  });

  pi.on("session_shutdown", () => {
    dispose?.();
    dispose = undefined;
    model = undefined;
    extensionCtx = undefined;
    latestUserMessage = "";
  });

  pi.events.on(PERMISSION_GATE_READY, (data) => {
    if (dispose) return;
    arLog("PERMISSION_GATE_READY received");
    const registerAuthorizer = (
      data as
        | {
            registerAuthorizer?: (
              name: string,
              fn: (
                details: PromptPermissionDetails,
                log: AuthorizerLog,
              ) => Promise<AuthorizerVerdict> | AuthorizerVerdict,
            ) => () => void;
          }
        | undefined
    )?.registerAuthorizer;
    if (!registerAuthorizer) {
      arLog("PERMISSION_GATE_READY: no registerAuthorizer");
      return;
    }
    const authorize = (details: PromptPermissionDetails, log: AuthorizerLog) => {
      arLog("authorize called:", details.surface, details.value);
      return doAuthorize(
        details,
        log,
        () => model,
        extensionCtx,
        () => latestUserMessage,
        undefined,
      )
        .then((v) => {
          arLog("authorize returned:", v.kind);
          return v;
        })
        .catch((err) => {
          arLog("authorize threw:", err instanceof Error ? err.message : String(err));
          throw err;
        });
    };
    dispose = registerAuthorizer("auto-review", authorize);
    arLog("registered auto-review");
  });
}
