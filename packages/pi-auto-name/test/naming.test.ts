import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssistantMessage, Model } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import autoName from "../index.ts";
import { buildPrompt, deriveTitle, generateTitle, MAX_TITLE_LENGTH } from "../title.ts";

function fakeAssistantMessage(text: string): AssistantMessage {
  return { content: [{ type: "text", text }] } as AssistantMessage;
}

function fakeModel(): Model<any> {
  return { provider: "test", id: "test-model" } as Model<any>;
}

type Handler = (event: { messageType: "user"; prompt: string }, ctx: ExtensionContext) => void;

/** Stub ExtensionAPI capturing the before_agent_start handler and session name. */
function fakePi(sessionName: string | undefined, complete?: any) {
  let handler: Handler | undefined;
  let name = sessionName;
  let calls = 0;
  const appendUsage = vi.fn();
  const pi = {
    on(_event: string, registered: Handler) {
      handler = registered;
    },
    appendUsage,
    getSessionName: () => name,
    setSessionName(next: string) {
      name = next;
    },
  } as unknown as ExtensionAPI;
  const ctx = {
    model: fakeModel(),
    signal: undefined,
    modelRegistry: {
      complete: () => {
        calls++;
        return complete;
      },
    },
  } as unknown as ExtensionContext;
  autoName(pi);
  return {
    submit(prompt: string) {
      handler?.({ messageType: "user", prompt }, ctx);
    },
    /** Simulate a custom-message run (pi.sendMessage with triggerTurn). */
    triggerCustom() {
      (handler as unknown as (event: { messageType: "custom" }, ctx: ExtensionContext) => void)?.(
        { messageType: "custom" },
        ctx,
      );
    },
    nameManually(next: string) {
      name = next;
    },
    get name() {
      return name;
    },
    get calls() {
      return calls;
    },
    get usageRecords() {
      return appendUsage.mock.calls.map(([record]) => record);
    },
  };
}

/** Flush the fire-and-forget naming promise started by submit(). */
async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("deriveTitle", () => {
  it("returns a plain answer as is", () => {
    expect(deriveTitle("Fix login bug")).toBe("Fix login bug");
  });

  it("strips surrounding quotes and trailing punctuation", () => {
    expect(deriveTitle('"Fix login bug"')).toBe("Fix login bug");
    expect(deriveTitle("`Fix login bug`")).toBe("Fix login bug");
    expect(deriveTitle("Fix login bug.")).toBe("Fix login bug");
  });

  it("uses the first non-empty line", () => {
    expect(deriveTitle("\n  Fix login bug  \nBecause it fails")).toBe("Fix login bug");
  });

  it("returns undefined for an empty answer", () => {
    expect(deriveTitle("")).toBeUndefined();
    expect(deriveTitle("\n  \n")).toBeUndefined();
    expect(deriveTitle('"""')).toBeUndefined();
  });

  it("clips long titles with an ellipsis", () => {
    const long = "a".repeat(MAX_TITLE_LENGTH + 10);
    expect(deriveTitle(long)).toBe(`${"a".repeat(MAX_TITLE_LENGTH - 1)}…`);
  });
});

describe("buildPrompt", () => {
  it("includes the prompt excerpt", () => {
    const context = buildPrompt("Fix the login bug");
    expect(context.messages[0]?.role).toBe("user");
    expect(String((context.messages[0] as { content: string }).content)).toContain(
      "Fix the login bug",
    );
  });

  it("caps the excerpt sent to the model", () => {
    const context = buildPrompt("x".repeat(3000));
    expect(String((context.messages[0] as { content: string }).content).length).toBeLessThan(2100);
  });
});

describe("generateTitle", () => {
  it("derives the title from the reply text", async () => {
    const seen: { message?: string; options?: any } = {};
    const title = await generateTitle(
      "Fix the login bug",
      fakeModel(),
      async (_model, context, options) => {
        seen.message = String((context.messages[0] as { content: string }).content);
        seen.options = options;
        return fakeAssistantMessage('"Fix login bug"\n');
      },
    );
    expect(title).toBe("Fix login bug");
    expect(seen.options.maxTokens).toBeGreaterThan(0);
    expect(seen.message).toContain("Fix the login bug");
  });

  it("propagates model failures", async () => {
    await expect(
      generateTitle("Fix", fakeModel(), async () => {
        throw new Error("offline");
      }),
    ).rejects.toThrow("offline");
  });
});

describe("before_agent_start", () => {
  it("names the session after the first prompt", async () => {
    const session = fakePi(undefined, Promise.resolve(fakeAssistantMessage("Fix login bug")));
    session.submit("fix the login bug in auth.ts");
    expect(session.calls).toBe(1);
    await flush();
    expect(session.name).toBe("Fix login bug");
  });

  it("never renames a session the user already named", async () => {
    const session = fakePi("my session", Promise.resolve(fakeAssistantMessage("Other")));
    session.submit("fix the login bug");
    await flush();
    expect(session.calls).toBe(0);
    expect(session.name).toBe("my session");
  });

  it("ignores slash commands and empty prompts", async () => {
    const session = fakePi(undefined, Promise.resolve(fakeAssistantMessage("X")));
    session.submit("/name mine");
    session.submit("   ");
    await flush();
    expect(session.calls).toBe(0);
    expect(session.name).toBeUndefined();
  });

  it("leaves the session unnamed when the model call fails", async () => {
    const session = fakePi(undefined, Promise.reject(new Error("offline")));
    session.submit("fix the login bug");
    await flush();
    expect(session.name).toBeUndefined();
  });

  it("keeps a manual name set while the model call is in flight", async () => {
    let release: (message: AssistantMessage) => void = () => {};
    const pending = new Promise<AssistantMessage>((resolve) => {
      release = resolve;
    });
    const session = fakePi(undefined, pending);
    session.submit("fix the login bug");
    // The user names the session manually while the call is running.
    session.nameManually("manual");
    release(fakeAssistantMessage("Fix login bug"));
    await flush();
    expect(session.name).toBe("manual");
  });

  it("skips a second naming call once the session is named", async () => {
    const session = fakePi(undefined, Promise.resolve(fakeAssistantMessage("Fix login bug")));
    session.submit("first prompt");
    session.submit("second prompt");
    await flush();
    expect(session.calls).toBe(1);
  });

  it("records the naming call's usage on the session", async () => {
    const reply = fakeAssistantMessage("Fix login bug");
    Object.assign(reply, {
      provider: "test",
      model: "test-model",
      usage: { input: 3, output: 4, totalTokens: 7 },
    });
    const session = fakePi(undefined, Promise.resolve(reply));
    session.submit("fix the login bug");
    await flush();
    expect(session.usageRecords).toEqual([
      {
        kind: "auto-name",
        provider: "test",
        model: "test-model",
        usage: { input: 3, output: 4, totalTokens: 7 },
      },
    ]);
  });

  it("records nothing for an answer without usage", async () => {
    const session = fakePi(undefined, Promise.resolve(fakeAssistantMessage("Fix login bug")));
    session.submit("fix the login bug");
    await flush();
    expect(session.usageRecords).toEqual([]);
  });

  it("ignores custom-message runs (pi.sendMessage with triggerTurn)", async () => {
    const session = fakePi(undefined, Promise.resolve(fakeAssistantMessage("X")));
    session.triggerCustom();
    await flush();
    expect(session.calls).toBe(0);
    expect(session.name).toBeUndefined();
  });
});
