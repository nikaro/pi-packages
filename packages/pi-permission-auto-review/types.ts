/** An authorizer's answer: allow, deny, or defer ("ask the user instead"). */
export type AuthorizerVerdict =
  | { kind: "allow" }
  | { kind: "deny"; reason?: string }
  | { kind: "defer" };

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
