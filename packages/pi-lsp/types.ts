export interface LspPosition {
  line: number;
  character: number;
}

export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

export interface LspDiagnostic {
  range: LspRange;
  severity?: number;
  code?: string | number;
  codeDescription?: { href?: string };
  source?: string;
  message: string;
}

export interface LspTextEdit {
  range: LspRange;
  newText: string;
}

export interface WorkspaceEdit {
  changes?: Record<string, LspTextEdit[]>;
  documentChanges?: Array<{
    textDocument?: { uri?: string; version?: number | null };
    edits?: LspTextEdit[];
  }>;
}

export interface CodeAction {
  title: string;
  kind?: string;
  edit?: WorkspaceEdit;
  data?: unknown;
}

export interface DiagnosticEntry {
  path: string;
  uri: string;
  diagnostics: LspDiagnostic[];
}

export interface JsonRpcMessage {
  jsonrpc?: "2.0";
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface StatusContext {
  cwd: string;
  ui: { setStatus: (key: string, value: string | undefined) => void };
}

/** A running pi-container sandbox that LSP servers are spawned into. */
export interface ContainerTarget {
  /** Runtime CLI binary, e.g. "container" or "docker". */
  runtime: string;
  name: string;
}
