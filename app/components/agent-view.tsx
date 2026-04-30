"use client";

import { useEffect, useState } from "react";
import {
  Loader2,
  CheckCircle2,
  XCircle,
  Circle,
  Play,
  ExternalLink,
  Send,
} from "lucide-react";
import type { AgentTask, ChatMessage } from "@/lib/types";
import { piecesFromLegacyChatMessage } from "@/lib/cursor-agent-pieces";
import {
  Conversation,
  ConversationContent,
  ConversationScrollButton,
} from "@/components/ai-elements/conversation";
import { Message, MessageContent } from "@/components/ai-elements/message";
import { AssistantTimeline } from "@/components/assistant-timeline";

interface AgentViewProps {
  task: AgentTask | null;
  onSendMessage?: (taskId: string, message: string) => void;
  onKillSession?: (taskId: string, sessionId: string) => void;
}

export const AgentView = ({
  task,
  onSendMessage,
  onKillSession,
}: AgentViewProps) => {
  const [inputMessage, setInputMessage] = useState("");
  const [isStuck, setIsStuck] = useState(false);
  const [stuckDuration, setStuckDuration] = useState(0);
  const [isKilling, setIsKilling] = useState(false);

  useEffect(() => {
    const resetStuckState = () => {
      setIsStuck(false);
      setStuckDuration(0);
    };

    if (!task || task.status !== "running") {
      const timeout = window.setTimeout(resetStuckState, 0);
      return () => window.clearTimeout(timeout);
    }

    const lastMessage = task.messages[task.messages.length - 1];
    if (!lastMessage?.isStreaming) {
      const timeout = window.setTimeout(resetStuckState, 0);
      return () => window.clearTimeout(timeout);
    }

    const lastUpdateTime = lastMessage.lastUpdateTime;
    if (!lastUpdateTime) {
      return;
    }

    const checkStuck = () => {
      const timeSinceLastUpdate = Date.now() - lastUpdateTime;
      const secondsStuck = Math.floor(timeSinceLastUpdate / 1000);

      if (secondsStuck >= 10) {
        setIsStuck(true);
        setStuckDuration(secondsStuck);
      } else {
        setIsStuck(false);
        setStuckDuration(0);
      }
    };

    const interval = setInterval(checkStuck, 1000);

    return () => clearInterval(interval);
  }, [task, task?.messages, task?.messages?.length]);

  if (!task) {
    return (
      <div className="bg-muted/30 flex flex-1 items-center justify-center">
        <div className="text-center">
          <Circle className="text-muted-foreground mx-auto mb-3 size-12" />
          <p className="text-muted-foreground text-sm">
            Select a project action to start an agent
          </p>
          <p className="text-muted-foreground mt-1 text-xs">
            Agents will run in parallel across different repos
          </p>
        </div>
      </div>
    );
  }

  const { messages, repoName, status, error } = task;

  const handleOpenInCursor = () => {
    const cursorUrl = `cursor://file/${task.repoPath}?windowId=_blank`;
    window.open(cursorUrl, "_blank");
  };

  const handleOpenInCursorKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      handleOpenInCursor();
    }
  };

  const handleKillSession = async () => {
    if (!task?.sessionId || isKilling) return;

    setIsKilling(true);
    try {
      const response = await fetch(`/api/agent?sessionId=${task.sessionId}`, {
        method: "DELETE",
      });

      if (response.ok) {
        if (onKillSession) {
          onKillSession(task.id, task.sessionId);
        }
      }
    } catch {
      /* ignore */
    } finally {
      setIsKilling(false);
    }
  };

  return (
    <div className="bg-background flex flex-1 flex-col overflow-hidden">
      <div className="bg-card border-border shrink-0 border-b px-4 py-3">
        <div className="flex items-center gap-2">
          <TaskStatusIcon status={status} />
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-sm font-medium">{repoName}</h3>
            <p className="text-muted-foreground text-xs capitalize">
              {task.action.replace("-", " ")}
            </p>
            <p className="text-muted-foreground mt-0.5 truncate font-mono text-[10px]">
              {task.repoPath}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {task.sessionId && (
              <div className="border-border bg-secondary/50 flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] text-green-600 dark:text-green-400">
                <div className="size-1.5 animate-pulse rounded-full bg-green-500" />
                <span className="font-medium">Session Active</span>
              </div>
            )}
            {task.tokenCount > 0 && (
              <span className="bg-muted text-muted-foreground rounded px-2 py-0.5 text-[10px]">
                {task.tokenCount} tokens
              </span>
            )}
            <button
              type="button"
              onClick={handleOpenInCursor}
              onKeyDown={handleOpenInCursorKeyDown}
              className="bg-secondary text-secondary-foreground hover:bg-primary/10 inline-flex items-center gap-1.5 rounded px-2 py-1 text-[10px] font-medium transition-colors"
              aria-label="Open in Cursor"
              tabIndex={0}
            >
              <ExternalLink className="size-3" />
              Open in Cursor
            </button>
          </div>
        </div>
      </div>

      {isStuck && status === "running" && (
        <div className="bg-amber-50/80 dark:bg-amber-950/30 m-4 rounded-lg border border-amber-200 p-3 dark:border-amber-900">
          <div className="flex items-center justify-between">
            <div>
              <div className="flex items-center gap-2 text-amber-700 dark:text-amber-400">
                <Circle className="size-4 animate-pulse" />
                <span className="text-xs font-medium">
                  Agent appears stuck ({stuckDuration}s with no updates)
                </span>
              </div>
              <p className="mt-1 text-xs text-amber-800 dark:text-amber-300">
                The agent may be processing a slow operation, or it could be
                hung. You can wait or force stop.
              </p>
            </div>
            <button
              type="button"
              onClick={handleKillSession}
              disabled={isKilling}
              className="ml-3 rounded border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-medium text-red-600 transition-colors hover:bg-red-100 disabled:opacity-50 dark:border-red-900 dark:bg-red-950/30 dark:text-red-400 dark:hover:bg-red-950/50"
            >
              {isKilling ? "Stopping..." : "Force Stop"}
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="bg-destructive/10 m-4 rounded-lg border border-destructive/30 p-3">
          <div className="text-destructive flex items-center gap-2">
            <XCircle className="size-4" />
            <span className="text-xs font-medium">Error</span>
          </div>
          <p className="text-destructive mt-1 text-xs">{error}</p>
        </div>
      )}

      <Conversation className="min-h-0 flex-1">
        <ConversationContent className="gap-6 pb-6">
          {messages.map((message) => (
            <AgentMessageBubble key={message.id} message={message} />
          ))}
        </ConversationContent>
        <ConversationScrollButton />
      </Conversation>

      {task && task.sessionId && onSendMessage && (
        <div className="bg-card border-border shrink-0 border-t">
          {isStuck && (
            <div className="px-3 pt-3 pb-2">
              <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 dark:border-amber-700 dark:bg-amber-950/40">
                <div className="flex items-start gap-2">
                  <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-amber-600 dark:text-amber-400" />
                  <div className="min-w-0 flex-1">
                    <div className="mb-1 flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-amber-900 dark:text-amber-100">
                        Agent appears stuck
                      </span>
                      <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-700 dark:bg-amber-900/50 dark:text-amber-300">
                        {stuckDuration}s no activity
                      </span>
                    </div>
                    <p className="mb-2 text-xs text-amber-800 dark:text-amber-200 text-balance">
                      No updates received for {stuckDuration} seconds. Long job can take up to 2 mins to complete, 
                      if you believe the job is stuck, try
                      sending a message to unblock the agent.
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          onSendMessage(
                            task.id,
                            "Please continue with your task. If you're stuck, let me know what the issue is."
                          );
                          setIsStuck(false);
                        }}
                        className="rounded bg-amber-200 px-3 py-1.5 text-xs font-medium text-amber-900 transition-colors hover:bg-amber-300 dark:bg-amber-800 dark:text-amber-100 dark:hover:bg-amber-700"
                      >
                        Send &ldquo;Continue&rdquo;
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onSendMessage(
                            task.id,
                            "What's your current status? Are you waiting for something?"
                          );
                          setIsStuck(false);
                        }}
                        className="rounded bg-amber-200 px-3 py-1.5 text-xs font-medium text-amber-900 transition-colors hover:bg-amber-300 dark:bg-amber-800 dark:text-amber-100 dark:hover:bg-amber-700"
                      >
                        Ask Status
                      </button>
                      <button
                        type="button"
                        onClick={() => setIsStuck(false)}
                        className="ml-auto px-2 py-1 text-xs text-amber-700 hover:text-amber-900 dark:text-amber-300 dark:hover:text-amber-100"
                      >
                        Dismiss
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          <div className="p-3">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (inputMessage.trim() && (status !== "running" || isStuck)) {
                  onSendMessage(task.id, inputMessage.trim());
                  setInputMessage("");
                  setIsStuck(false);
                }
              }}
              className="flex gap-2"
            >
              <input
                type="text"
                value={inputMessage}
                onChange={(e) => setInputMessage(e.target.value)}
                placeholder={
                  isStuck
                    ? "Type a message to unblock the agent..."
                    : status === "running"
                      ? "Agent is working..."
                      : status === "failed"
                        ? "Task failed - enter message to retry"
                        : "Send a follow-up message..."
                }
                disabled={status === "running" && !isStuck}
                className={`border-border bg-background text-foreground focus:ring-ring flex-1 rounded-lg border px-3 py-2 text-sm outline-none focus:ring-2 disabled:cursor-not-allowed disabled:opacity-50 ${
                  isStuck
                    ? "border-amber-400 focus:ring-amber-500 dark:border-amber-600 dark:focus:ring-amber-600"
                    : ""
                }`}
                aria-label="Follow-up message"
              />
              <button
                type="submit"
                disabled={
                  !inputMessage.trim() || (status === "running" && !isStuck)
                }
                className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium text-white transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                  isStuck
                    ? "bg-amber-600 hover:bg-amber-700"
                    : "bg-primary hover:bg-primary/90"
                }`}
                aria-label="Send message"
              >
                {status === "running" && !isStuck ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    <span className="text-xs">Working</span>
                  </>
                ) : (
                  <>
                    <Send className="size-4" />
                    {isStuck ? "Unstick" : "Send"}
                  </>
                )}
              </button>
            </form>

            <div className="text-muted-foreground mt-2 flex items-center justify-between text-[10px]">
              <div className="flex items-center gap-1">
                <div className="size-1.5 rounded-full bg-green-500" />
                <span>Active session: {task.sessionId.slice(0, 8)}</span>
              </div>
              <span>{task.messages.length} messages in conversation</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

const AgentMessageBubble = ({ message }: { message: ChatMessage }) => {
  if (message.role === "user") {
    return (
      <Message from="user">
        <MessageContent className="max-w-[92%]">
          <span className="text-foreground whitespace-pre-wrap">
            {message.content}
          </span>
        </MessageContent>
      </Message>
    );
  }

  const pieces = piecesFromLegacyChatMessage(message);

  return (
    <Message from="assistant">
      <MessageContent className="w-full min-w-0">
        {message.isStreaming && pieces.length === 0 ? (
          <div className="text-muted-foreground flex items-center gap-2 text-sm">
            <Loader2 className="size-4 animate-spin" />
            Starting agent…
          </div>
        ) : null}

        {(pieces.length > 0 || message.isStreaming) && (
          <>
            {message.isStreaming && pieces.length > 0 ? (
              <div className="text-muted-foreground mb-2 flex items-center gap-2 text-xs font-medium">
                <Loader2 aria-hidden className="size-3 animate-spin" />
                Streaming…
              </div>
            ) : null}
            <AssistantTimeline
              isStreaming={Boolean(message.isStreaming)}
              pieces={pieces}
            />
          </>
        )}

        {!message.isStreaming &&
        pieces.length === 0 &&
        !message.content?.trim() ? (
          <p className="text-muted-foreground text-sm italic">
            No assistant output recorded.
          </p>
        ) : null}
      </MessageContent>
    </Message>
  );
};

interface TaskStatusIconProps {
  status: AgentTask["status"];
}

const TaskStatusIcon = ({ status }: TaskStatusIconProps) => {
  switch (status) {
    case "pending":
      return <Circle className="size-4 text-zinc-400" />;
    case "running":
      return <Play className="fill-primary size-4 text-blue-500" />;
    case "completed":
      return <CheckCircle2 className="size-4 text-green-500" />;
    case "failed":
      return <XCircle className="size-4 text-red-500" />;
  }
};
