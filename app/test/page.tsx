"use client";

import {
  Conversation,
  ConversationContent,
  ConversationEmptyState,
  ConversationScrollButton,
} from "@/components/ai-elements/conversation";
import { Message, MessageContent } from "@/components/ai-elements/message";
import { AssistantTimeline } from "@/components/assistant-timeline";
import type { AssistantPiece } from "@/lib/types";
import {
  applyAssistantUpdate,
  newAssistantPieceId,
} from "@/lib/cursor-agent-pieces";
import { Loader2, Send, Sparkles } from "lucide-react";
import { useState } from "react";

type StoredMessage =
  | { id: string; role: "user"; text: string }
  | { id: string; role: "assistant"; pieces: AssistantPiece[] };

const newMsgId = () =>
  typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : `msg-${Date.now()}-${Math.random().toString(36).slice(2)}`;

export default function TestPage() {
  const [workingDir, setWorkingDir] = useState(
    typeof process !== "undefined" && process.cwd ? process.cwd() : "/Users/manglekuo/dev"
  );
  const [prompt, setPrompt] = useState(
    "List key apps and landing page sections of the repo"
  );
  const [messages, setMessages] = useState<StoredMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [livePieces, setLivePieces] = useState<AssistantPiece[]>([]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!workingDir || !prompt || isStreaming) return;

    const userMsg: StoredMessage = {
      id: newMsgId(),
      role: "user",
      text: prompt,
    };
    setMessages((prev) => [...prev, userMsg]);
    setLivePieces([]);
    setIsStreaming(true);

    const currentPrompt = prompt;
    setPrompt("");

    try {
      const res = await fetch("/api/test-agent", {
        body: JSON.stringify({
          message: currentPrompt,
          workingDirectory: workingDir,
        }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      });

      if (!res.ok) {
        const errData = (await res.json()) as { error?: string };
        throw new Error(errData.error || "Failed to run agent");
      }

      const reader = res.body?.getReader();
      if (!reader) throw new Error("No response body");

      const decoder = new TextDecoder();
      let buffer = "";
      let accumulator: AssistantPiece[] = [];

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          try {
            const data = JSON.parse(line.slice(6)) as Record<string, unknown>;
            accumulator = applyAssistantUpdate(accumulator, data);
            setLivePieces([...accumulator]);
          } catch {
            /* skip bad chunk */
          }
        }
      }

      setMessages((prev) => [
        ...prev,
        { id: newMsgId(), pieces: accumulator, role: "assistant" },
      ]);
      setLivePieces([]);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error";
      setMessages((prev) => [
        ...prev,
        {
          id: newMsgId(),
          pieces: [
            {
              id: newAssistantPieceId(),
              kind: "error",
              text: message,
            },
          ],
          role: "assistant",
        },
      ]);
      setLivePieces([]);
    } finally {
      setIsStreaming(false);
    }
  };

  return (
    <div className="dark bg-background text-foreground flex h-screen flex-col">
      <header className="bg-card border-border border-b px-4 py-3">
        <div className="flex items-center gap-3">
          <Sparkles aria-hidden className="text-primary size-5" />
          <div>
            <h1 className="text-lg font-semibold">Cursor SDK Test</h1>
            <p className="text-muted-foreground text-xs">
              Shared piece reducer +{" "}
              <span className="text-foreground font-medium">Vercel AI Elements</span>{" "}
              (same as main app agent view)
            </p>
          </div>
        </div>
      </header>

      <div className="bg-card border-border border-b px-4 py-3">
        <label className="text-muted-foreground mb-1 block text-xs">
          Working Directory (absolute path):
        </label>
        <input
          aria-label="Agent working directory"
          className="bg-background border-border text-foreground focus:ring-ring w-full rounded-lg border px-3 py-2 text-sm outline-none focus:ring-2"
          onChange={(e) => setWorkingDir(e.target.value)}
          placeholder="/Users/username/project"
          type="text"
          value={workingDir}
        />
      </div>

      <Conversation className="min-h-0 flex-1">
        <ConversationContent className="gap-6 pb-8">
          {messages.length === 0 && livePieces.length === 0 && (
            <ConversationEmptyState
              description="Tool calls, reasoning, and markdown use the shared AssistantTimeline."
              title="No runs yet"
            />
          )}

          {messages.map((msg) =>
            msg.role === "user" ? (
              <Message from="user" key={msg.id}>
                <MessageContent className="max-w-[90%]">
                  <span className="whitespace-pre-wrap">{msg.text}</span>
                </MessageContent>
              </Message>
            ) : (
              <Message from="assistant" key={msg.id}>
                <MessageContent>
                  <AssistantTimeline isStreaming={false} pieces={msg.pieces} />
                </MessageContent>
              </Message>
            )
          )}

          {isStreaming && livePieces.length > 0 ? (
            <Message from="assistant">
              <MessageContent className="w-full">
                <div className="text-muted-foreground mb-2 flex items-center gap-2 text-xs font-medium">
                  <Loader2 aria-hidden className="size-3 animate-spin" />
                  Streaming…
                </div>
                <AssistantTimeline isStreaming={isStreaming} pieces={livePieces} />
              </MessageContent>
            </Message>
          ) : null}

          {isStreaming && livePieces.length === 0 ? (
            <Message from="assistant">
              <MessageContent className="text-muted-foreground flex items-center gap-2 text-sm">
                <Loader2 aria-hidden className="size-4 animate-spin" />
                Starting agent…
              </MessageContent>
            </Message>
          ) : null}
        </ConversationContent>
        <ConversationScrollButton />
      </Conversation>

      <form
        className="bg-card border-border border-t p-4"
        onSubmit={handleSubmit}
      >
        <div className="flex gap-2">
          <input
            aria-label="Prompt for the agent"
            className="bg-background border-border text-foreground focus:ring-ring flex-1 rounded-lg border px-3 py-2 text-sm outline-none focus:ring-2 disabled:opacity-50"
            disabled={isStreaming}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Enter your prompt..."
            type="text"
            value={prompt}
          />
          <button
            className="bg-primary text-primary-foreground hover:bg-primary/90 inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50"
            disabled={!workingDir || !prompt || isStreaming}
            type="submit"
          >
            {isStreaming ? (
              <>
                <Loader2 aria-hidden className="size-4 animate-spin" />
                Running
              </>
            ) : (
              <>
                <Send aria-hidden className="size-4" />
                Send
              </>
            )}
          </button>
        </div>
        <p className="text-muted-foreground mt-2 text-xs">
          Cloud Agent API may require a Pro plan. Plain text export of answer:{" "}
          <code className="text-foreground">
            assistantPiecesToPlainText(pieces)
          </code>
        </p>
      </form>
    </div>
  );
}
