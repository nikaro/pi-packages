export type PermissionState = "allow" | "deny" | "ask";

export interface DenyWithReason {
  action: "deny";
  reason: string;
}

export interface AskWithReason {
  action: "ask";
  reason?: string;
}

export type PermissionValue = PermissionState | DenyWithReason | AskWithReason;

/**
 * A surface's rules: a pattern-to-verdict map, or a bare rule value that
 * stands for a single `*` rule ("*": "allow" under `permission`).
 */
export type SurfaceConfig = PermissionValue | Record<string, PermissionValue>;

export interface PermissionConfig {
  authorizerChain?: string[];
  permission: Record<string, SurfaceConfig>;
}

export interface ResolvedRule {
  state: PermissionState;
  reason?: string;
}

export interface AuthorizerLog {
  review(event: string, details?: Record<string, unknown>): void;
  debug(event: string, details?: Record<string, unknown>): void;
}

export interface PromptPermissionDetails {
  surface: string;
  value: string;
}

export type AuthorizerVerdict =
  | { kind: "allow" }
  | { kind: "deny"; reason?: string }
  | { kind: "defer" };

export type Authorizer = (
  details: PromptPermissionDetails,
  log: AuthorizerLog,
) => Promise<AuthorizerVerdict> | AuthorizerVerdict;

export interface PermissionGateReadyEvent {
  sessionId: string;
  registerAuthorizer: (name: string, authorizer: Authorizer) => () => void;
}

export const PERMISSION_GATE_READY = "permission-gate:ready";
