import { estimateTokens as estimateMessageTokens } from "@earendil-works/pi-coding-agent";

export function estimateStringTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Estimate the size of an observation line as it is actually rendered in
 * summaries: "[id] YYYY-MM-DD HH:MM [relevance] content". The pool budget
 * caps rendered memory text, so count the whole line — counting only the
 * content would undercount the id, timestamp, and relevance tag that every
 * line carries.
 */
export function observationLineTokenCount(observation: {
  id: string;
  timestamp: string;
  relevance: string;
  content: string;
}): number {
  return estimateStringTokens(
    `[${observation.id}] ${observation.timestamp} [${observation.relevance}] ${observation.content}`,
  );
}

export function estimateEntryTokens(entry: {
  type: string;
  message?: unknown;
  content?: unknown;
  summary?: unknown;
}): number {
  if (entry.type === "message" && entry.message) {
    return estimateMessageTokens(entry.message as Parameters<typeof estimateMessageTokens>[0]);
  }
  if (entry.type === "custom_message" && entry.content) {
    const content = entry.content;
    if (typeof content === "string") return estimateStringTokens(content);
    if (Array.isArray(content)) {
      let total = 0;
      for (const block of content) {
        if (block.type === "text" && block.text) total += estimateStringTokens(block.text);
      }
      return total;
    }
  }
  if (entry.type === "branch_summary" && typeof entry.summary === "string") {
    return estimateStringTokens(entry.summary);
  }
  return 0;
}
