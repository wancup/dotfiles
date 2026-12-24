import type { SessionProjection } from "@earendil-works/pi-coding-agent";

const MAX_USER_MESSAGES = 5;
const MAX_TOOL_CALLS = 20;
const MAX_ENTRY_CHARS = 4_000;
const MAX_TRANSCRIPT_CHARS = 20_000;

type TranscriptEntry = { role: "user" | "tool"; text: string };

export function buildTranscript(messages: SessionProjection["messages"], toolCallId: string): TranscriptEntry[] {
  const entries: TranscriptEntry[] = [];
  let users = MAX_USER_MESSAGES;
  let tools = MAX_TOOL_CALLS;
  let remaining = MAX_TRANSCRIPT_CHARS;

  function add(role: TranscriptEntry["role"], text: string) {
    const limit = Math.min(MAX_ENTRY_CHARS, remaining);
    const clipped = text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
    entries.push({ role, text: clipped });
    remaining -= clipped.length;
  }

  for (let i = messages.length - 1; i >= 0 && remaining > 0 && (users || tools); i--) {
    const message = messages[i]!;
    if (message.role === "user" && users) {
      const text = typeof message.content === "string"
        ? message.content
        : message.content.flatMap((part) => part.type === "text" ? [part.text] : []).join("\n");
      if (!text.trim()) continue;
      add("user", text);
      users--;
    } else if (message.role === "assistant" && tools) {
      const calls = message.content.filter((part) => part.type === "toolCall");
      // tool_callの時点で、今回の呼び出しと並列実行予定の操作も履歴に含まれる。
      if (calls.some(({ id }) => id === toolCallId || toolCallId.startsWith(`${id}/`))) continue;
      for (const call of calls.reverse()) {
        if (!tools || !remaining) break;
        add("tool", `${call.name}: ${JSON.stringify(call.arguments)}`);
        tools--;
      }
    }
  }
  return entries.reverse();
}
