/** What a rule can say: let it through, block it, or ask first. */
export type PermissionState = "allow" | "deny" | "ask";

/** A deny rule with a reason, shown to the model when the call is blocked. */
export interface DenyWithReason {
  action: "deny";
  reason: string;
}

/** An ask rule with a reason, shown in the ask dialog. */
export interface AskWithReason {
  action: "ask";
  reason?: string;
}

/** One rule value as written in the config file. */
export type PermissionValue = PermissionState | DenyWithReason | AskWithReason;

/**
 * Everything one surface says, straight from the config file. Either a map
 * of pattern to verdict, or a single bare verdict that stands for one rule:
 * { "*": verdict }.
 */
export type SurfaceConfig = PermissionValue | Record<string, PermissionValue>;

/** The contents of a permissions.json file. */
export interface PermissionConfig {
  /** Names of authorizers to consult, in order, when a rule says ask. */
  authorizerChain?: string[];
  /**
   * How long to wait for a user answer on an ask prompt, in milliseconds.
   * Zero disables the timeout. Defaults to 300000 (5 minutes).
   */
  timeoutMs?: number;
  /** Rules per surface: "bash", "path", "*", ... */
  permission: Record<string, SurfaceConfig>;
}

/** One rule after loading: a verdict plus the reason to show when it applies. */
export interface ResolvedRule {
  state: PermissionState;
  reason?: string;
}

/**
 * Hooks the gate hands to every authorizer. Authorizers can report their own
 * events here; the gate itself does not use them.
 */
export interface AuthorizerLog {
  review(event: string, details?: Record<string, unknown>): void;
  debug(event: string, details?: Record<string, unknown>): void;
}

/** The ask the gate sends to an authorizer: which surface, what value, and —
 * for "ask" rules — the reason the rule carries, so a reviewer can weigh the
 * policy's intent.
 */
export interface PromptPermissionDetails {
  surface: string;
  value: string;
  reason?: string;
}

/**
 * An authorizer's answer. "defer" means "no opinion, ask someone else" — for
 * the gate, someone else is the user.
 */
export type AuthorizerVerdict =
  | { kind: "allow" }
  | { kind: "deny"; reason?: string }
  | { kind: "defer" };

/**
 * An authorizer is a helper that can answer an ask on the gate's behalf, for
 * example a model-backed review. It runs inside the gate's tool-call check.
 */
export type Authorizer = (
  details: PromptPermissionDetails,
  log: AuthorizerLog,
) => Promise<AuthorizerVerdict> | AuthorizerVerdict;

/**
 * Sent as "permission-gate:ready" when a session starts, so authorizer
 * extensions can register themselves with the gate.
 */
export interface PermissionGateReadyEvent {
  sessionId: string;
  registerAuthorizer: (name: string, authorizer: Authorizer) => () => void;
}

export const PERMISSION_GATE_READY = "permission-gate:ready";
