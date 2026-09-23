import assert from "node:assert";
import { describe, it } from "node:test";
import type { AssistantMessage, Model } from "@earendil-works/pi-ai";
import {
  buildPrompt,
  doAuthorize,
  extractValue,
  parseVerdict,
  reviewWithModel,
  surfaceOf,
} from "../review.ts";
import type { AuthorizerLog, PromptPermissionDetails } from "../types.ts";

function fakeAssistantMessage(text: string): AssistantMessage {
  return { content: [{ type: "text", text }] } as any;
}

function fakeModel(): Model<any> {
  return { provider: "test", id: "test-model" } as any;
}

function fakeDetails(
  overrides: Partial<PromptPermissionDetails> = {},
): PromptPermissionDetails {
  return {
    requestId: "req-1",
    source: "tool_call",
    surface: "bash",
    ...overrides,
  } as PromptPermissionDetails;
}

function fakeLog(): AuthorizerLog & {
  entries: Array<{ event: string; details?: Record<string, unknown> }>;
} {
  const entries: Array<{ event: string; details?: Record<string, unknown> }> =
    [];
  return {
    review(event, details) {
      entries.push({ event, details });
    },
    debug(event, details) {
      entries.push({ event, details });
    },
    entries,
  };
}

describe("parseVerdict", () => {
  it("parses allow", () => {
    const v = parseVerdict('{"outcome":"allow","risk":"low","rationale":"ok"}');
    assert.deepStrictEqual(v, {
      outcome: "allow",
      risk: "low",
      rationale: "ok",
    });
  });

  it("parses deny", () => {
    const v = parseVerdict(
      '{"outcome":"deny","risk":"high","rationale":"dangerous"}',
    );
    assert.deepStrictEqual(v, {
      outcome: "deny",
      risk: "high",
      rationale: "dangerous",
    });
  });

  it("parses defer", () => {
    const v = parseVerdict(
      '{"outcome":"defer","risk":"medium","rationale":"unclear"}',
    );
    assert.deepStrictEqual(v, {
      outcome: "defer",
      risk: "medium",
      rationale: "unclear",
    });
  });

  it("rejects invalid JSON", () => {
    assert.strictEqual(parseVerdict("not json"), undefined);
  });

  it("ignores extra fields", () => {
    const v = parseVerdict(
      '{"outcome":"allow","risk":"low","rationale":"ok","extra":"x"}',
    );
    assert.deepStrictEqual(v, {
      outcome: "allow",
      risk: "low",
      rationale: "ok",
    });
  });

  it("rejects missing fields", () => {
    assert.strictEqual(
      parseVerdict('{"outcome":"allow","risk":"low"}'),
      undefined,
    );
  });

  it("rejects allow + critical", () => {
    assert.strictEqual(
      parseVerdict('{"outcome":"allow","risk":"critical","rationale":"bad"}'),
      undefined,
    );
  });

  it("rejects bad risk for allow", () => {
    assert.strictEqual(
      parseVerdict('{"outcome":"allow","risk":"unknown","rationale":"ok"}'),
      undefined,
    );
  });

  it("normalizes invalid risk to medium for defer", () => {
    const v = parseVerdict(
      '{"outcome":"defer","risk":"ambiguous","rationale":"unclear"}',
    );
    assert.deepStrictEqual(v, {
      outcome: "defer",
      risk: "medium",
      rationale: "unclear",
    });
  });

  it("rejects empty rationale", () => {
    assert.strictEqual(
      parseVerdict('{"outcome":"allow","risk":"low","rationale":""}'),
      undefined,
    );
  });

  it("rejects long rationale", () => {
    const rationale = "x".repeat(601);
    assert.strictEqual(
      parseVerdict(
        `{"outcome":"allow","risk":"low","rationale":"${rationale}"}`,
      ),
      undefined,
    );
  });

  it("extracts JSON from markdown fence", () => {
    const v = parseVerdict(
      '```json\n{"outcome":"allow","risk":"low","rationale":"ok"}\n```',
    );
    assert.deepStrictEqual(v, {
      outcome: "allow",
      risk: "low",
      rationale: "ok",
    });
  });

  it("extracts JSON from prose", () => {
    const v = parseVerdict(
      'Sure! Here is the verdict: {"outcome":"deny","risk":"high","rationale":"nope"} Hope that helps.',
    );
    assert.deepStrictEqual(v, {
      outcome: "deny",
      risk: "high",
      rationale: "nope",
    });
  });

  it("rejects truncated JSON", () => {
    assert.strictEqual(
      parseVerdict('{"outcome":"allow","risk":"low"}'),
      undefined,
    );
  });
});

describe("extractValue", () => {
  it("external_directory prefers accessIntent.matchValues[0]", () => {
    const d = fakeDetails({
      accessIntent: {
        surface: "external_directory",
        matchValues: ["/a/b"],
        boundaryValue: "/a/b",
      },
      path: "/c/d",
      value: "/e/f",
    });
    assert.strictEqual(extractValue(d, "external_directory"), "/a/b");
  });

  it("external_directory falls back to path", () => {
    const d = fakeDetails({ path: "/c/d", value: "/e/f" });
    assert.strictEqual(extractValue(d, "external_directory"), "/c/d");
  });

  it("bash prefers accessIntent.matchValues[0]", () => {
    const d = fakeDetails({
      accessIntent: {
        surface: "bash",
        matchValues: ["rm -rf /"],
        boundaryValue: null,
      },
      command: "ls",
      value: "cat",
    });
    assert.strictEqual(extractValue(d, "bash"), "rm -rf /");
  });

  it("bash falls back to value", () => {
    const d = fakeDetails({ value: "cat" });
    assert.strictEqual(extractValue(d, "bash"), "cat");
  });

  it("bash with only accessIntent returns matchValues[0]", () => {
    const d = fakeDetails({
      accessIntent: {
        surface: "bash",
        matchValues: ["rm -rf /"],
        boundaryValue: null,
      },
    });
    assert.strictEqual(extractValue(d, "bash"), "rm -rf /");
  });
});

describe("buildPrompt", () => {
  it("includes surface and value labels", () => {
    const p = buildPrompt(
      "external_directory",
      "/tmp",
      "/home/user",
      "read logs",
    );
    assert(p.systemPrompt.includes("Policy:"));
    assert(p.userMessage.includes("Surface: external_directory"));
    assert(p.userMessage.includes("Value: /tmp"));
    assert(p.userMessage.includes("Working directory: /home/user"));
    assert(p.userMessage.includes("User context: read logs"));
  });

  it("includes surface label for bash", () => {
    const p = buildPrompt("bash", "ls -la", "/home/user", "list files");
    assert(p.systemPrompt.includes("Policy:"));
    assert(p.userMessage.includes("Surface: bash"));
    assert(p.userMessage.includes("Value: ls -la"));
    assert(p.userMessage.includes("Working directory: /home/user"));
    assert(p.userMessage.includes("User context: list files"));
  });

  it("truncates user context", () => {
    const long = "x".repeat(1000);
    const p = buildPrompt("bash", "ls", "/", long);
    assert(p.userMessage.includes("x".repeat(500)));
    assert(!p.userMessage.includes("x".repeat(501)));
  });

  it("sanitizes newlines and backticks", () => {
    const p = buildPrompt("bash", "ls`\nrm", "/ho`me", "");
    assert(p.userMessage.includes("Value: lsrm"));
    assert(p.userMessage.includes("Working directory: /home"));
    assert(!p.userMessage.includes("ls`"));
    assert(!p.userMessage.includes("`rm"));
    assert(!p.userMessage.includes("ho`me"));
  });
});

describe("reviewWithModel", () => {
  it("returns allow when model says allow", async () => {
    const completeFn = async () =>
      fakeAssistantMessage(
        '{"outcome":"allow","risk":"low","rationale":"safe"}',
      );
    const result = await reviewWithModel(
      fakeModel(),
      "bash",
      "ls",
      "/",
      "",
      completeFn,
    );
    assert.strictEqual(result.verdict.kind, "allow");
    assert.strictEqual(result.deferReason, undefined);
    assert(result.latencyMs >= 0);
  });

  it("returns deny when model says deny", async () => {
    const completeFn = async () =>
      fakeAssistantMessage(
        '{"outcome":"deny","risk":"high","rationale":"dangerous"}',
      );
    const result = await reviewWithModel(
      fakeModel(),
      "bash",
      "rm -rf /",
      "/",
      "",
      completeFn,
    );
    assert.strictEqual(result.verdict.kind, "deny");
    assert.ok(
      "reason" in result.verdict && result.verdict.reason === "dangerous",
    );
  });

  it("returns defer when model says defer", async () => {
    const completeFn = async () =>
      fakeAssistantMessage(
        '{"outcome":"defer","risk":"medium","rationale":"unclear"}',
      );
    const result = await reviewWithModel(
      fakeModel(),
      "bash",
      "some-cmd",
      "/",
      "",
      completeFn,
    );
    assert.strictEqual(result.verdict.kind, "defer");
    assert.strictEqual(result.deferReason, "non-allow-verdict");
  });

  it("returns defer on invalid JSON", async () => {
    const completeFn = async () => fakeAssistantMessage("not json");
    const result = await reviewWithModel(
      fakeModel(),
      "bash",
      "cmd",
      "/",
      "",
      completeFn,
    );
    assert.strictEqual(result.verdict.kind, "defer");
    assert.strictEqual(result.deferReason, "invalid-verdict-json");
    assert.strictEqual(result.rawText, "not json");
  });

  it("retries and succeeds on second valid JSON", async () => {
    let calls = 0;
    const completeFn = async () => {
      calls++;
      if (calls === 1) return fakeAssistantMessage("not json");
      return fakeAssistantMessage(
        '{"outcome":"allow","risk":"low","rationale":"ok"}',
      );
    };
    const result = await reviewWithModel(
      fakeModel(),
      "bash",
      "cmd",
      "/",
      "",
      completeFn,
    );
    assert.strictEqual(calls, 2);
    assert.strictEqual(result.verdict.kind, "allow");
    assert.strictEqual(result.deferReason, undefined);
  });

  it("retries when response is empty", async () => {
    let calls = 0;
    const completeFn = async () => {
      calls++;
      if (calls < 3) return fakeAssistantMessage("");
      return fakeAssistantMessage(
        '{"outcome":"allow","risk":"low","rationale":"ok"}',
      );
    };
    const result = await reviewWithModel(
      fakeModel(),
      "bash",
      "cmd",
      "/",
      "",
      completeFn,
    );
    assert.strictEqual(calls, 3);
    assert.strictEqual(result.verdict.kind, "allow");
    assert.strictEqual(result.deferReason, undefined);
  });

  it("defers after retries exhaust on persistent invalid JSON", async () => {
    let calls = 0;
    const completeFn = async () => {
      calls++;
      return fakeAssistantMessage("still not json");
    };
    const result = await reviewWithModel(
      fakeModel(),
      "bash",
      "cmd",
      "/",
      "",
      completeFn,
    );
    assert.strictEqual(calls, 3);
    assert.strictEqual(result.verdict.kind, "defer");
    assert.strictEqual(result.deferReason, "invalid-verdict-json");
    assert.strictEqual(result.rawText, "still not json");
  });

  it("returns defer on timeout", async () => {
    const prev = process.env.PI_BASH_AUTO_REVIEW_TIMEOUT_MS;
    process.env.PI_BASH_AUTO_REVIEW_TIMEOUT_MS = "50";
    const completeFn = async (
      _model: unknown,
      _ctx: unknown,
      options?: { signal?: AbortSignal },
    ) => {
      return new Promise<AssistantMessage>((_, reject) => {
        const signal = options?.signal;
        if (signal) {
          const onAbort = () => reject(new Error("aborted"));
          if (signal.aborted) {
            onAbort();
          } else {
            signal.addEventListener("abort", onAbort, { once: true });
          }
        }
      });
    };
    try {
      const result = await reviewWithModel(
        fakeModel(),
        "bash",
        "cmd",
        "/",
        "",
        completeFn,
      );
      assert.strictEqual(result.verdict.kind, "defer");
      assert.strictEqual(result.deferReason, "timeout");
    } finally {
      if (prev === undefined) {
        delete process.env.PI_BASH_AUTO_REVIEW_TIMEOUT_MS;
      } else {
        process.env.PI_BASH_AUTO_REVIEW_TIMEOUT_MS = prev;
      }
    }
  });

  it("returns defer on thrown error", async () => {
    const completeFn = async () => {
      throw new Error("boom");
    };
    const result = await reviewWithModel(
      fakeModel(),
      "bash",
      "cmd",
      "/",
      "",
      completeFn,
    );
    assert.strictEqual(result.verdict.kind, "defer");
    assert.strictEqual(result.deferReason, "call-failed");
    assert.strictEqual(result.errorMessage, "boom");
  });
});

describe("doAuthorize", () => {
  it("reviews any surface, not just bash/external_directory", async () => {
    const completeFn = async () =>
      fakeAssistantMessage(
        '{"outcome":"allow","risk":"low","rationale":"safe"}',
      );
    const d = fakeDetails({
      accessIntent: {
        surface: "path",
        matchValues: ["/tmp"],
        boundaryValue: "/tmp",
      },
    });
    const log = fakeLog();
    const verdict = await doAuthorize(
      d,
      log,
      () => fakeModel(),
      undefined,
      () => "",
      completeFn,
    );
    assert.strictEqual(verdict.kind, "allow");
  });

  it("defers when no model", async () => {
    const d = fakeDetails({ command: "ls" });
    const log = fakeLog();
    const verdict = await doAuthorize(
      d,
      log,
      () => undefined,
      undefined,
      () => "",
      undefined,
    );
    assert.strictEqual(verdict.kind, "defer");
    assert.strictEqual(log.entries[0]?.details?.deferReason, "no-model");
  });

  it("defers when no value", async () => {
    const d = fakeDetails({
      command: undefined,
      value: null,
      accessIntent: undefined,
      payload: {
        kind: "bash",
        request: {
          requester: { agentName: null, forwarded: false, sessionId: null },
          surface: "bash",
          toolName: "bash",
          invokedToolName: null,
          value: "",
          matchedPattern: null,
          commandContext: null,
          executedUnit: null,
        },
        evidence: [],
        annotations: [],
      },
    });
    const log = fakeLog();
    const verdict = await doAuthorize(
      d,
      log,
      () => fakeModel(),
      undefined,
      () => "",
      undefined,
    );
    assert.strictEqual(verdict.kind, "defer");
    assert.ok(log.entries[0]?.details?.modelId);
  });

  it("allows when model allows", async () => {
    const completeFn = async () =>
      fakeAssistantMessage(
        '{"outcome":"allow","risk":"low","rationale":"safe"}',
      );
    const d = fakeDetails({ command: "ls" });
    const log = fakeLog();
    const verdict = await doAuthorize(
      d,
      log,
      () => fakeModel(),
      undefined,
      () => "",
      completeFn,
    );
    assert.strictEqual(verdict.kind, "allow");
    assert.strictEqual(log.entries[0]?.details?.verdict, "allow");
    assert.ok(log.entries[0]?.details?.modelId);
  });

  it("denies when model denies", async () => {
    const completeFn = async () =>
      fakeAssistantMessage(
        '{"outcome":"deny","risk":"high","rationale":"nope"}',
      );
    const d = fakeDetails({ command: "rm -rf /" });
    const log = fakeLog();
    const verdict = await doAuthorize(
      d,
      log,
      () => fakeModel(),
      undefined,
      () => "",
      completeFn,
    );
    assert.strictEqual(verdict.kind, "deny");
  });

  it("defers when model defers", async () => {
    const completeFn = async () =>
      fakeAssistantMessage(
        '{"outcome":"defer","risk":"medium","rationale":"unclear"}',
      );
    const d = fakeDetails({ command: "weird-cmd" });
    const log = fakeLog();
    const verdict = await doAuthorize(
      d,
      log,
      () => fakeModel(),
      undefined,
      () => "",
      completeFn,
    );
    assert.strictEqual(verdict.kind, "defer");
  });
});

describe("surfaceOf", () => {
  it("reads accessIntent.surface first", () => {
    const d = fakeDetails({
      accessIntent: { surface: "bash", matchValues: [], boundaryValue: null },
      surface: "external_directory",
    });
    assert.strictEqual(surfaceOf(d), "bash");
  });

  it("falls back to details.surface", () => {
    const d = fakeDetails({ surface: "bash" });
    assert.strictEqual(surfaceOf(d), "bash");
  });

  it("falls back to payload.request.surface", () => {
    const d = fakeDetails({
      surface: undefined,
      payload: {
        request: { surface: "bash" },
      } as unknown as PromptPermissionDetails["payload"],
    });
    assert.strictEqual(surfaceOf(d), "bash");
  });
});
