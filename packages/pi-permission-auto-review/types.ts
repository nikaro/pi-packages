export type AuthorizerVerdict =
  | { kind: "allow" }
  | { kind: "deny"; reason?: string }
  | { kind: "defer" };

export interface AuthorizerLog {
  review(event: string, details?: Record<string, unknown>): void;
  debug(event: string, details?: Record<string, unknown>): void;
}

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
