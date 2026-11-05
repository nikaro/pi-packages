/** An authorizer's answer: allow, deny, or defer ("ask the user instead"). */
export type AuthorizerVerdict =
  | { kind: "allow" }
  | { kind: "deny"; reason?: string }
  | { kind: "defer" };

/**
 * The execution environment a reviewed call runs in. "container" means
 * pi-container's sandbox is active and only the mounted guest paths reach the
 * host; "os" means the call runs directly on the host with the user's
 * permissions. The reviewer judges blast radius against this, not against
 * bare path names.
 */
export interface SandboxContext {
  mode: "container" | "os";
  /** Guest path the host workspace is bind-mounted at (container mode). */
  guestWorkspace?: string;
  /** Guest paths bind-mounted from the host and whether writes reach it. */
  mounts?: { guest: string; readOnly: boolean }[];
}

/** Hooks for reporting review events; the gate passes these to every authorizer. */
export interface AuthorizerLog {
  review(event: string, details?: Record<string, unknown>): void;
  debug(event: string, details?: Record<string, unknown>): void;
}

/**
 * The permission request as this extension may receive it. The gate itself
 * sends only { surface, value }; the other fields exist because the request
 * shape came from the upstream permission system, and extractValue picks the
 * most specific value from whichever fields are set.
 */
export interface PromptPermissionDetails {
  requestId: string;
  source?: string;
  surface?: string;
  agentName?: string | null;
  accessIntent?: {
    surface?: string;
    matchValues?: string[];
    boundaryValue?: string | null;
  } | null;
  path?: string;
  command?: string | undefined;
  value?: string | null;
  /** The ask rule's reason, when the rule carries one. */
  reason?: string;
  /** Where the reviewed call actually runs. Not sent by the gate: the
   * extension fills it from pi-container's "container:sandbox" event. */
  sandbox?: SandboxContext;
  payload?: {
    kind?: string;
    request?: {
      surface?: string;
      requester?: {
        agentName: string | null;
        forwarded: boolean;
        sessionId: string | null;
      };
      toolName?: string;
      invokedToolName?: string | null;
      value?: string;
      matchedPattern?: string | null;
      commandContext?: string | null;
      executedUnit?: string | null;
    };
    evidence?: unknown[];
    annotations?: unknown[];
  };
}
