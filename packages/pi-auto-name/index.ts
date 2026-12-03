/**
 * Names the session after the first submitted prompt.
 *
 * A one-shot model call turns the first real prompt into a short title.
 * Sessions the user named with /name are never touched, and a failed call
 * leaves the session unnamed until the next prompt.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { generateTitle } from "./title.ts";

export default function autoName(pi: ExtensionAPI) {
  // True while a naming call is in flight, so prompts submitted before the
  // first call resolves do not start a duplicate.
  let naming = false;

  pi.on("before_agent_start", (event, ctx) => {
    // Custom-message runs (pi.sendMessage with triggerTurn) carry no prompt;
    // naming only makes sense for a real user prompt.
    if (event.messageType !== "user") return;

    // The session name doubles as the "already named" flag: it persists in
    // the session file, so resumed sessions stay untouched and a manual
    // /name always wins.
    if (pi.getSessionName() !== undefined || naming) return;

    const prompt = event.prompt.trim();
    if (!prompt || prompt.startsWith("/")) return;

    naming = true;
    // The title is cosmetic: run it in the background so the agent loop
    // never waits on it, and swallow every failure.
    void titleSession(pi, prompt, ctx).finally(() => {
      naming = false;
    });
  });
}

async function titleSession(
  pi: ExtensionAPI,
  prompt: string,
  ctx: ExtensionContext,
): Promise<void> {
  const { model } = ctx;
  if (!model) return;
  const complete = ctx.modelRegistry.complete.bind(ctx.modelRegistry);
  try {
    const title = await generateTitle(
      prompt,
      model,
      async (model, context, options) => {
        const reply = await complete(model, context, options);
        if (reply.usage)
          pi.appendUsage({
            kind: "auto-name",
            provider: reply.provider,
            model: reply.model,
            usage: reply.usage,
          });
        return reply;
      },
      ctx.signal,
    );
    if (title && pi.getSessionName() === undefined) pi.setSessionName(title);
  } catch {
    // cosmetic
  }
}
