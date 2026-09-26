import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The audit log is always on, so tests must not write to the real ~/.pi
process.env.PI_CODING_AGENT_DIR ??= mkdtempSync(join(tmpdir(), "pi-permission-gate-test-"));
