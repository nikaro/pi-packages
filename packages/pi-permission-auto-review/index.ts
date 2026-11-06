/**
 * The auto-review authorizer extension.
 *
 * When a permission rule says "ask", the gate can call authorizers. This
 * extension registers one: it sends the tool call to a model, which answers
 * allow, deny, or defer. Defer means "not sure, ask the user".
 */
import type { Api, Model } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
// Logging lives in the gate's log module: one shared file, per-extension tags
import { createLogger } from "../pi-permission-gate/log.ts";
// The sandbox event contract lives with the runtime that emits it
import { CONTAINER_SANDBOX_EVENT } from "../pi-container/src/runtime.ts";
import type { ContainerSandboxEvent } from "../pi-container/src/runtime.ts";
import { doAuthorize } from "./review.ts";
import type {
  AuthorizerLog,
  AuthorizerVerdict,
  PromptPermissionDetails,
  SandboxContext,
} from "./types.ts";

const PERMISSION_GATE_READY = "permission-gate:ready";
const logger = createLogger("auto-review");

export default function createBashAutoReviewExtension(pi: ExtensionAPI): void {
  let model: Model<Api> | undefined;
  let extensionCtx: ExtensionContext | undefined;
  let latestUserMessage = "";
  let dispose: (() => void) | undefined;
  // Where tool calls run: pi-container announces its boundary on
  // "container:sandbox"; without it, calls run directly on the host OS.
  // Never reset this on session_start/session_shutdown: pi awaits
  // session_start handlers sequentially in load order, so pi-container's
  // handler (and the sandbox event it emits) runs before this extension's
  // session_start when pi-container loads first — a reset here would clobber
  // container mode back to os for the whole session. pi-container re-emits
  // on every session_start, so the listener keeps this current.
  let sandbox: SandboxContext = { mode: "os" };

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
    // Keep the latest user message: the reviewer sees it as context for
    // what the agent is trying to do
    latestUserMessage = event.text;
  });

  pi.on("session_shutdown", () => {
    dispose?.();
    dispose = undefined;
    model = undefined;
    extensionCtx = undefined;
    latestUserMessage = "";
  });

  // pi-container announces its boundary here; the reviewer needs it to judge
  // whether a path in the reviewed call can reach the host
  pi.events.on(CONTAINER_SANDBOX_EVENT, (data) => {
    const event = data as ContainerSandboxEvent | undefined;
    if (!event?.active) {
      sandbox = { mode: "os" };
      return;
    }
    sandbox = {
      mode: "container",
      guestWorkspace: event.guestWorkspace,
      mounts: event.mounts,
    };
    logger.debug("container sandbox active, guest workspace:", event.guestWorkspace);
  });

  // The gate announces itself at session start; register our authorizer once
  pi.events.on(PERMISSION_GATE_READY, (data) => {
    if (dispose) return; // already registered for this session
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
        { ...details, sandbox },
        log,
        () => model,
        extensionCtx,
        () => latestUserMessage,
        undefined,
      )
        .then((v) => {
          // The verdict trail belongs in the info log: every ask handed to
          // the reviewer should be traceable without debug mode.
          const parts = [v.kind, details.surface, details.value];
          if (v.kind === "deny" && v.reason) parts.push(v.reason);
          logger.info(...parts);
          return v;
        })
        .catch((err) => {
          logger.info(
            "error",
            details.surface,
            details.value,
            err instanceof Error ? err.message : String(err),
          );
          throw err;
        });
    };
    dispose = registerAuthorizer("auto-review", authorize);
    logger.debug("registered auto-review");
  });
}
