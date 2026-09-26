import type { Api, Model } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
// Logging is consolidated in the gate's log module: one file, per-extension tags
import { createLogger } from "../pi-permission-gate/log.ts";
import { doAuthorize } from "./review.ts";
import type { AuthorizerLog, AuthorizerVerdict, PromptPermissionDetails } from "./types.ts";

const PERMISSION_GATE_READY = "permission-gate:ready";
const logger = createLogger("auto-review");

export default function createBashAutoReviewExtension(pi: ExtensionAPI): void {
  let model: Model<Api> | undefined;
  let extensionCtx: ExtensionContext | undefined;
  let latestUserMessage = "";
  let dispose: (() => void) | undefined;

  pi.on("session_start", (_event, ctx) => {
    logger.debug("session_start");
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
    logger.debug("PERMISSION_GATE_READY received");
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
      logger.debug("PERMISSION_GATE_READY: no registerAuthorizer");
      return;
    }
    const authorize = (details: PromptPermissionDetails, log: AuthorizerLog) => {
      logger.debug("authorize called:", details.surface, details.value);
      return doAuthorize(
        details,
        log,
        () => model,
        extensionCtx,
        () => latestUserMessage,
        undefined,
      )
        .then((v) => {
          logger.debug("authorize returned:", v.kind);
          return v;
        })
        .catch((err) => {
          logger.debug("authorize threw:", err instanceof Error ? err.message : String(err));
          throw err;
        });
    };
    dispose = registerAuthorizer("auto-review", authorize);
    logger.debug("registered auto-review");
  });
}
