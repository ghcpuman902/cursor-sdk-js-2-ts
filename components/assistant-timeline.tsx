"use client";

import { MessageResponse } from "@/components/ai-elements/message";
import {
  Reasoning,
  ReasoningContent,
  ReasoningTrigger,
} from "@/components/ai-elements/reasoning";
import {
  Tool,
  ToolContent,
  ToolHeader,
  ToolInput,
  ToolOutput,
} from "@/components/ai-elements/tool";
import type { AssistantPiece } from "@/lib/types";
import { useMemo } from "react";

export type AssistantTimelineProps = {
  pieces: AssistantPiece[];
  isStreaming: boolean;
};

export const AssistantTimeline = ({
  pieces,
  isStreaming,
}: AssistantTimelineProps) => {
  const reasoningIndices = useMemo(
    () =>
      pieces
        .map((p, i) => (p.kind === "reasoning" ? i : -1))
        .filter((i) => i >= 0),
    [pieces]
  );

  return (
    <div className="flex w-full min-w-0 max-w-full flex-col gap-3">
      {pieces.map((piece, index) => {
        if (piece.kind === "reasoning") {
          const reasoningIndex = reasoningIndices.indexOf(index);
          const isLastReasoning =
            reasoningIndex === reasoningIndices.length - 1;
          return (
            <Reasoning
              defaultOpen={isStreaming && isLastReasoning}
              isStreaming={isStreaming && isLastReasoning}
              key={piece.id}
            >
              <ReasoningTrigger />
              <ReasoningContent>
                {piece.text.trim() ? piece.text : " "}
              </ReasoningContent>
            </Reasoning>
          );
        }

        if (piece.kind === "tool") {
          const { part } = piece;
          const openByDefault =
            part.state === "output-available" ||
            part.state === "output-error";
          return (
            <Tool defaultOpen={openByDefault} key={piece.id}>
              <ToolHeader
                state={part.state}
                title={part.toolName}
                toolName={part.toolName}
                type="dynamic-tool"
              />
              <ToolContent>
                <ToolInput input={part.input ?? {}} />
                <ToolOutput errorText={part.errorText} output={part.output} />
              </ToolContent>
            </Tool>
          );
        }

        if (piece.kind === "summary") {
          return (
            <div
              className="border-primary/40 text-muted-foreground border-l-2 pl-3 text-sm"
              key={piece.id}
            >
              <p className="text-primary mb-1 font-medium text-xs uppercase tracking-wide">
                Run summary
              </p>
              <MessageResponse>{piece.text}</MessageResponse>
            </div>
          );
        }

        if (piece.kind === "error") {
          return (
            <div
              className="bg-destructive/10 text-destructive rounded-md border border-destructive/30 px-3 py-2 text-sm"
              key={piece.id}
            >
              <p className="font-medium">Agent error</p>
              <p className="mt-1">{piece.text}</p>
            </div>
          );
        }

        return (
          <MessageResponse className="w-full min-w-0" key={piece.id}>
            {piece.text || " "}
          </MessageResponse>
        );
      })}
    </div>
  );
};
