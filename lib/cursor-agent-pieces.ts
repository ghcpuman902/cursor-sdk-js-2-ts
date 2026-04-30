import type { DynamicToolUIPart } from "ai";
import type {
  AgentUpdate,
  AssistantPiece,
  ChatMessage,
  ToolCall,
} from "@/lib/types";

export const newAssistantPieceId = () =>
  typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : `piece-${Date.now()}-${Math.random().toString(36).slice(2)}`;

export const assistantPiecesToPlainText = (
  pieces: AssistantPiece[]
): string =>
  pieces
    .filter((p): p is Extract<AssistantPiece, { kind: "text" }> => p.kind === "text")
    .map((p) => p.text)
    .join("");

const findToolPieceIndexToComplete = (
  pieces: AssistantPiece[],
  data: AgentUpdate
): number => {
  if (data.callId) {
    const byId = pieces.findIndex(
      (p) =>
        p.kind === "tool" &&
        p.part.toolCallId === data.callId &&
        (p.part.state === "input-available" ||
          p.part.state === "input-streaming")
    );
    if (byId !== -1) {
      return byId;
    }
  }

  let lastMatch = -1;
  pieces.forEach((p, i) => {
    if (
      p.kind !== "tool" ||
      (p.part.state !== "input-available" &&
        p.part.state !== "input-streaming")
    ) {
      return;
    }
    if (data.toolCall?.type && p.part.toolName !== data.toolCall.type) {
      return;
    }
    lastMatch = i;
  });
  return lastMatch;
};

const toolCallToDynamicPart = (
  callId: string,
  tc: ToolCall
): DynamicToolUIPart => {
  const base = {
    toolCallId: callId,
    toolName: tc.type,
    type: "dynamic-tool" as const,
  };
  const err = tc.result?.error;
  const hasErr = err !== undefined;

  if (tc.result && hasErr) {
    const errorText =
      typeof err === "string"
        ? err
        : JSON.stringify(err, null, 2);
    return {
      ...base,
      errorText,
      input: tc.args ?? {},
      state: "output-error",
    };
  }

  if (tc.result && tc.result.status === "success" && tc.result.value !== undefined) {
    return {
      ...base,
      input: tc.args ?? {},
      output: tc.result.value,
      state: "output-available",
    };
  }

  if (tc.result) {
    return {
      ...base,
      input: tc.args ?? {},
      output:
        tc.result.value !== undefined
          ? tc.result.value
          : tc.result,
      state: "output-available",
    };
  }

  return {
    ...base,
    input: tc.args ?? {},
    state: "input-available",
  };
};

/** Build timeline from persisted shape (no `pieces`) for backward compatibility. */
export const piecesFromLegacyChatMessage = (
  msg: ChatMessage
): AssistantPiece[] => {
  if (msg.pieces && msg.pieces.length > 0) {
    return msg.pieces;
  }

  const out: AssistantPiece[] = [];

  if (msg.metadata?.thinking?.trim()) {
    out.push({
      id: newAssistantPieceId(),
      kind: "reasoning",
      text: msg.metadata.thinking,
    });
  }

  if (msg.metadata?.toolCalls) {
    for (const [callId, tc] of Object.entries(msg.metadata.toolCalls)) {
      out.push({
        id: newAssistantPieceId(),
        kind: "tool",
        part: toolCallToDynamicPart(callId, tc),
      });
    }
  }

  if (msg.content?.trim()) {
    out.push({
      id: newAssistantPieceId(),
      kind: "text",
      text: msg.content,
    });
  }

  for (const s of msg.metadata?.summaries ?? []) {
    out.push({
      id: newAssistantPieceId(),
      kind: "summary",
      text: s,
    });
  }

  return out;
};

export const applyAssistantUpdate = (
  prev: AssistantPiece[],
  raw: Record<string, unknown>
): AssistantPiece[] => {
  const data = raw as unknown as AgentUpdate;
  const next = [...prev];

  const appendText = (text: string) => {
    const last = next[next.length - 1];
    if (last?.kind === "text") {
      next[next.length - 1] = { ...last, text: last.text + text };
    } else {
      next.push({ id: newAssistantPieceId(), kind: "text", text });
    }
  };

  const appendReasoning = (text: string) => {
    const last = next[next.length - 1];
    if (last?.kind === "reasoning") {
      next[next.length - 1] = { ...last, text: last.text + text };
    } else {
      next.push({ id: newAssistantPieceId(), kind: "reasoning", text });
    }
  };

  switch (data.type) {
    case "text-delta": {
      if (data.text) {
        appendText(data.text);
      }
      return next;
    }
    case "thinking-delta": {
      if (data.text) {
        appendReasoning(data.text);
      }
      return next;
    }
    case "thinking-completed": {
      const suffix =
        data.thinkingDurationMs != null
          ? ` ✓ (${data.thinkingDurationMs}ms)`
          : " ✓";
      const last = next[next.length - 1];
      if (last?.kind === "reasoning") {
        next[next.length - 1] = { ...last, text: last.text + suffix };
      } else {
        next.push({
          id: newAssistantPieceId(),
          kind: "reasoning",
          text: suffix.trim(),
        });
      }
      return next;
    }
    case "summary": {
      if (data.summary) {
        next.push({
          id: newAssistantPieceId(),
          kind: "summary",
          text: data.summary,
        });
      }
      return next;
    }
    case "tool-call-started": {
      const toolName =
        typeof data.toolCall?.type === "string"
          ? data.toolCall.type
          : "tool";
      const toolCallId = data.callId ?? newAssistantPieceId();
      const part: DynamicToolUIPart = {
        type: "dynamic-tool",
        toolCallId,
        toolName,
        state: "input-available",
        input: data.toolCall?.args ?? {},
      };
      next.push({
        id: newAssistantPieceId(),
        kind: "tool",
        part,
      });
      return next;
    }
    case "tool-call-completed": {
      const idx = findToolPieceIndexToComplete(next, data);
      if (idx === -1) {
        return next;
      }
      const existing = next[idx];
      if (existing.kind !== "tool") {
        return next;
      }
      const result = data.toolCall?.result;
      const err = result?.error;
      const hasError =
        err !== undefined ||
        result?.status === "error" ||
        result?.status === "failed";

      const toolCallId = existing.part.toolCallId;
      const toolName = existing.part.toolName;
      const base = {
        toolCallId,
        toolName,
        type: "dynamic-tool" as const,
      };

      let newPart: DynamicToolUIPart;
      if (hasError) {
        const errorText =
          typeof err === "string"
            ? err
            : err !== undefined
              ? JSON.stringify(err, null, 2)
              : `Tool failed (${result?.status ?? "unknown"})`;
        newPart = {
          ...base,
          errorText,
          input: existing.part.input ?? data.toolCall?.args ?? {},
          state: "output-error",
        };
      } else {
        const value =
          result?.value !== undefined ? result.value : result ?? data.toolCall;
        newPart = {
          ...base,
          input: existing.part.input ?? data.toolCall?.args ?? {},
          output: value,
          state: "output-available",
        };
      }
      next[idx] = { ...existing, part: newPart };
      return next;
    }
    case "error": {
      const t = data.text ?? "Unknown error";
      next.push({ id: newAssistantPieceId(), kind: "error", text: t });
      return next;
    }
    default:
      return next;
  }
};
