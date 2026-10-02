/**
 * Turn the first user prompt into a short session title with one model call.
 */
import type { Api, AssistantMessage, Context, Model } from "@earendil-works/pi-ai";

// Cap on the model's answer: titles are short, but reasoning models think first.
const MAX_TOKENS = 256;
// Prompt excerpt sent to the model, to bound the request size.
const MAX_PROMPT_CHARS = 2000;
// Session names longer than this clip in the session picker.
export const MAX_TITLE_LENGTH = 60;

export type CompleteFn = (
  model: Model<Api>,
  context: Context,
  options?: { signal?: AbortSignal; maxTokens?: number },
) => Promise<AssistantMessage>;

export function buildPrompt(prompt: string): Context {
  return {
    systemPrompt:
      "You name coding sessions. Reply with a short title for the session: " +
      "2 to 6 words, no quotes, no surrounding punctuation, no explanation. " +
      "Reply with the title only.",
    messages: [
      {
        role: "user",
        content: `Name the coding session that starts with this message:\n\n${prompt.slice(0, MAX_PROMPT_CHARS)}`,
        timestamp: Date.now(),
      },
    ],
  };
}

/** Normalize the model's answer into a display title, or undefined if nothing usable. */
export function deriveTitle(text: string): string | undefined {
  const line = text
    .split("\n")
    .map((candidate) => candidate.trim())
    .find((candidate) => candidate.length > 0);
  const stripped = line?.replace(/^["'`]+|["'`.]+$/g, "").trim();
  if (!stripped) return undefined;
  if (stripped.length <= MAX_TITLE_LENGTH) return stripped;
  return `${stripped.slice(0, MAX_TITLE_LENGTH - 1).trimEnd()}…`;
}

export async function generateTitle(
  prompt: string,
  model: Model<Api>,
  complete: CompleteFn,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const reply = await complete(model, buildPrompt(prompt), { signal, maxTokens: MAX_TOKENS });
  const text = reply.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("");
  return deriveTitle(text);
}
