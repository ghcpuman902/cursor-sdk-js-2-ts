import {
  Agent,
  CursorAgentError,
  type InteractionUpdate,
  type ModelSelection,
  type Run,
  type SDKAgent,
  type SDKMessage,
} from "@cursor/sdk";
import { randomUUID } from "crypto";
import { homedir } from "os";
import { dbOperations } from "@/lib/db";
import type { AgentTask, ChatMessage, ToolCall } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 600;

const DEFAULT_MODEL = process.env.CURSOR_MODEL ?? "composer-2";
const SESSION_TIMEOUT_MS = 30 * 60 * 1000;
const encoder = new TextEncoder();

type AgentSession = {
  agent: SDKAgent;
  lastAccess: number;
  workingDirectory: string;
  currentController?: ReadableStreamDefaultController;
  currentRun?: Run;
  isSubmitting: boolean;
};

type AgentRequestBody = {
  message?: string;
  model?: string;
  sessionId?: string;
  workingDirectory?: string;
  taskId?: string;
};

const agentSessions = new Map<string, AgentSession>();

const toModelSelection = (model?: string): ModelSelection => ({
  id: model || DEFAULT_MODEL,
});

const isStableSdkAgentId = (sessionId?: string) => {
  if (!sessionId) return false;
  return sessionId.startsWith("agent-") || sessionId.startsWith("bc-");
};

const toErrorMessage = (error: unknown) => {
  if (error instanceof CursorAgentError) {
    return error.message;
  }

  if (error instanceof Error) {
    if (error.message.includes("NGHTTP2") || error.message.includes("HTTP2")) {
      return "Connection to Cursor API lost. The agent may have timed out or encountered an internal error.";
    }

    return error.message;
  }

  return "Unknown error";
};

const enqueueSse = (
  controller: ReadableStreamDefaultController,
  data: Record<string, unknown>
) => {
  controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
};

const createAgent = async ({
  apiKey,
  model,
  workingDirectory,
}: {
  apiKey: string;
  model: ModelSelection;
  workingDirectory: string;
}) => {
  const userHome = homedir();

  console.log("Creating stable Cursor SDK agent");
  console.log("Home directory (local cwd):", userHome);
  console.log("Target repository:", workingDirectory);

  return Agent.create({
    apiKey,
    name: `Multi-Repo Agent: ${workingDirectory.split("/").pop() ?? "repo"}`,
    model,
    local: {
      cwd: userHome,
      settingSources: ["all"],
    },
  });
};

const resumeAgent = async ({
  apiKey,
  model,
  sessionId,
}: {
  apiKey: string;
  model: ModelSelection;
  sessionId: string;
}) => {
  console.log("Resuming stable Cursor SDK agent:", sessionId);

  return Agent.resume(sessionId, {
    apiKey,
    model,
    local: {
      cwd: homedir(),
      settingSources: ["all"],
    },
  });
};

const disposeSession = async (sessionId: string, session: AgentSession) => {
  try {
    if (session.currentRun?.supports("cancel")) {
      await session.currentRun.cancel();
    }
  } catch (error) {
    console.warn("Failed to cancel run during session disposal:", error);
  }

  try {
    await session.agent[Symbol.asyncDispose]();
  } catch (error) {
    console.warn("Failed to dispose agent session:", sessionId, error);
  }
};

const cleanupSessions = async () => {
  const now = Date.now();
  const expiredSessions = Array.from(agentSessions.entries()).filter(
    ([, session]) => now - session.lastAccess > SESSION_TIMEOUT_MS
  );

  for (const [sessionId, session] of expiredSessions) {
    console.log("Cleaning up old session:", sessionId);
    agentSessions.delete(sessionId);
    await disposeSession(sessionId, session);
  }
};

const buildContextualMessage = ({
  message,
  sessionDirectory,
  isFirstMessage,
}: {
  message: string;
  sessionDirectory: string;
  isFirstMessage: boolean;
}) => {
  if (!isFirstMessage) {
    return message;
  }

  return `CRITICAL: REPOSITORY LOCATION

The repository you need to work on is located at this ABSOLUTE PATH:
${sessionDirectory}

MANDATORY INSTRUCTIONS:
1. You have broad filesystem access from the home directory.
2. The target repository is at: ${sessionDirectory}
3. You are not currently in that directory. Navigate to it or use absolute paths every time you run commands.
4. For all file operations, use the absolute path: ${sessionDirectory}
5. For shell commands, always cd into the directory first: "cd ${sessionDirectory} && your-command"
6. Do not use relative paths for the target repository.

Now fulfill the user's request for the repository at ${sessionDirectory}:

${message}`;
};

const createAssistantMessage = (initialContent = ""): ChatMessage =>
  ({
    id: `msg-${randomUUID()}`,
    role: "assistant",
    content: initialContent,
    createdAt: Date.now(),
    isStreaming: true,
    metadata: {
      toolCalls: {},
      summaries: [],
      lastUpdateTime: Date.now(),
    },
  }) as ChatMessage;

const ensureAssistantMessage = (
  currentAssistantMessage: ChatMessage | null,
  initialContent = ""
) => currentAssistantMessage ?? createAssistantMessage(initialContent);

const normalizeToolCall = (update: Extract<
  InteractionUpdate,
  { type: "tool-call-started" | "partial-tool-call" | "tool-call-completed" }
>): ToolCall => ({
  type: String(update.toolCall.type),
  args:
    update.toolCall.args && typeof update.toolCall.args === "object"
      ? (update.toolCall.args as Record<string, unknown>)
      : undefined,
  result: update.toolCall.result
    ? {
        status: String(update.toolCall.result.status),
        value: "value" in update.toolCall.result ? update.toolCall.result.value : undefined,
        error: "error" in update.toolCall.result ? update.toolCall.result.error : undefined,
      }
    : undefined,
});

const updateTaskFromDelta = ({
  update,
  task,
  currentUserMessage,
  currentAssistantMessage,
  totalTokens,
}: {
  update: InteractionUpdate;
  task: AgentTask | null;
  currentUserMessage: ChatMessage | null;
  currentAssistantMessage: ChatMessage | null;
  totalTokens: number;
}) => {
  let nextAssistantMessage = currentAssistantMessage;
  let nextTotalTokens = totalTokens;

  if (!task) {
    return { currentAssistantMessage: nextAssistantMessage, totalTokens: nextTotalTokens };
  }

  if (update.type === "thinking-delta") {
    nextAssistantMessage = ensureAssistantMessage(nextAssistantMessage);
    nextAssistantMessage.metadata = {
      ...nextAssistantMessage.metadata,
      thinking: (nextAssistantMessage.metadata?.thinking || "") + update.text,
      toolCalls: nextAssistantMessage.metadata?.toolCalls || {},
      summaries: nextAssistantMessage.metadata?.summaries || [],
      lastUpdateTime: Date.now(),
    };
  }

  if (update.type === "text-delta") {
    nextAssistantMessage = ensureAssistantMessage(nextAssistantMessage, update.text);
    if (nextAssistantMessage.content !== update.text) {
      nextAssistantMessage.content += update.text;
    }
    nextAssistantMessage.metadata = {
      ...nextAssistantMessage.metadata,
      toolCalls: nextAssistantMessage.metadata?.toolCalls || {},
      summaries: nextAssistantMessage.metadata?.summaries || [],
      lastUpdateTime: Date.now(),
    };
  }

  if (update.type === "tool-call-started" || update.type === "partial-tool-call") {
    nextAssistantMessage = ensureAssistantMessage(nextAssistantMessage);
    nextAssistantMessage.metadata = {
      ...nextAssistantMessage.metadata,
      toolCalls: {
        ...nextAssistantMessage.metadata?.toolCalls,
        [update.callId]: {
          ...normalizeToolCall(update),
          startTime:
            nextAssistantMessage.metadata?.toolCalls?.[update.callId]?.startTime ??
            Date.now(),
        },
      },
      summaries: nextAssistantMessage.metadata?.summaries || [],
      lastUpdateTime: Date.now(),
    };
  }

  if (update.type === "tool-call-completed") {
    nextAssistantMessage = ensureAssistantMessage(nextAssistantMessage);
    const existingCall = nextAssistantMessage.metadata?.toolCalls?.[update.callId];
    nextAssistantMessage.metadata = {
      ...nextAssistantMessage.metadata,
      toolCalls: {
        ...nextAssistantMessage.metadata?.toolCalls,
        [update.callId]: {
          ...normalizeToolCall(update),
          startTime: existingCall?.startTime ?? Date.now(),
          endTime: Date.now(),
        },
      },
      summaries: nextAssistantMessage.metadata?.summaries || [],
      lastUpdateTime: Date.now(),
    };
  }

  if (update.type === "summary") {
    nextAssistantMessage = ensureAssistantMessage(nextAssistantMessage);
    nextAssistantMessage.metadata = {
      ...nextAssistantMessage.metadata,
      toolCalls: nextAssistantMessage.metadata?.toolCalls || {},
      summaries: [...(nextAssistantMessage.metadata?.summaries || []), update.summary],
      lastUpdateTime: Date.now(),
    };
  }

  if (update.type === "token-delta") {
    nextTotalTokens += update.tokens;
  }

  const updatedMessages = [...task.messages];

  if (currentUserMessage && !updatedMessages.some((message) => message.id === currentUserMessage.id)) {
    updatedMessages.push(currentUserMessage);
  }

  if (nextAssistantMessage) {
    const messageIndex = updatedMessages.findIndex(
      (message) => message.id === nextAssistantMessage?.id
    );

    if (messageIndex >= 0) {
      updatedMessages[messageIndex] = { ...nextAssistantMessage };
    } else {
      updatedMessages.push({ ...nextAssistantMessage });
    }
  }

  task.messages = updatedMessages;
  task.tokenCount = nextTotalTokens;
  task.lastActivityTime = Date.now();
  dbOperations.updateTask(task);

  return { currentAssistantMessage: nextAssistantMessage, totalTokens: nextTotalTokens };
};

const sdkMessageToLegacyUpdate = (event: SDKMessage) => {
  if (event.type === "task" && event.text) {
    return { type: "summary", summary: event.text };
  }

  if (event.type === "status" && event.status === "ERROR") {
    return { type: "error", text: event.message || "Agent run failed" };
  }

  return null;
};

export async function POST(req: Request) {
  let sessionIdForCleanup: string | null = null;

  try {
    const {
      message,
      model,
      sessionId: existingSessionId,
      workingDirectory,
      taskId,
    }: AgentRequestBody = await req.json();

    if (!message) {
      return Response.json({ error: "Message is required" }, { status: 400 });
    }

    const apiKey = process.env.CURSOR_API_KEY;
    if (!apiKey) {
      return Response.json({ error: "CURSOR_API_KEY not configured" }, { status: 500 });
    }

    await cleanupSessions();

    const directory = workingDirectory || process.cwd();
    const modelSelection = toModelSelection(model);
    const reusableSession =
      existingSessionId &&
      agentSessions.has(existingSessionId) &&
      agentSessions.get(existingSessionId)?.workingDirectory === directory;

    const isFirstMessage = !reusableSession;
    let agent: SDKAgent;

    if (reusableSession) {
      const session = agentSessions.get(existingSessionId)!;
      session.lastAccess = Date.now();
      sessionIdForCleanup = existingSessionId;
      agent = session.agent;

      if (session.isSubmitting) {
        if (session.currentRun?.supports("cancel")) {
          await session.currentRun.cancel();
        }

        if (session.currentController) {
          try {
            enqueueSse(session.currentController, {
              type: "error",
              text: "Submission interrupted - new request received",
            });
            session.currentController.close();
          } catch (error) {
            console.warn("Previous stream controller already closed:", error);
          }
        }

        session.currentRun = undefined;
        session.currentController = undefined;
        session.isSubmitting = false;
      }
    } else if (isStableSdkAgentId(existingSessionId)) {
      try {
        agent = await resumeAgent({ apiKey, model: modelSelection, sessionId: existingSessionId! });
        sessionIdForCleanup = agent.agentId;
      } catch (error) {
        console.warn("Failed to resume SDK agent; creating a new session:", error);
        agent = await createAgent({ apiKey, model: modelSelection, workingDirectory: directory });
      }
    } else {
      agent = await createAgent({ apiKey, model: modelSelection, workingDirectory: directory });
    }

    const sessionId = agent.agentId;
    sessionIdForCleanup = sessionId;

    if (!agentSessions.has(sessionId)) {
      agentSessions.set(sessionId, {
        agent,
        lastAccess: Date.now(),
        workingDirectory: directory,
        isSubmitting: false,
      });
    }

    const session = agentSessions.get(sessionId)!;
    session.lastAccess = Date.now();
    session.isSubmitting = true;

    const task = taskId ? dbOperations.getTask(taskId) : null;
    const sessionDirectory = session.workingDirectory;
    const contextualMessage = buildContextualMessage({
      message,
      sessionDirectory,
      isFirstMessage,
    });

    const readableStream = new ReadableStream({
      async start(controller) {
        session.currentController = controller;

        let streamClosed = false;
        let updateCount = 0;
        let currentUserMessage: ChatMessage | null = null;
        let currentAssistantMessage: ChatMessage | null = null;
        let totalTokens = task?.tokenCount || 0;
        let lastUpdateTime = Date.now();

        if (task) {
          currentUserMessage = {
            id: `msg-${randomUUID()}`,
            role: "user",
            content: message,
            createdAt: Date.now(),
            metadata: {
              lastUpdateTime: Date.now(),
            } as { lastUpdateTime: number },
          } as ChatMessage;
        }

        const saveFinalTaskState = (status: AgentTask["status"], error?: string) => {
          if (!task) return;

          if (currentAssistantMessage) {
            currentAssistantMessage.isStreaming = false;
          }

          task.status = status;
          task.error = error;

          const updatedMessages = [...task.messages];

          if (
            currentUserMessage &&
            !updatedMessages.some((existingMessage) => existingMessage.id === currentUserMessage?.id)
          ) {
            updatedMessages.push(currentUserMessage);
          }

          if (currentAssistantMessage) {
            const assistantIndex = updatedMessages.findIndex(
              (existingMessage) => existingMessage.id === currentAssistantMessage?.id
            );

            if (assistantIndex >= 0) {
              updatedMessages[assistantIndex] = { ...currentAssistantMessage };
            } else {
              updatedMessages.push({ ...currentAssistantMessage });
            }
          }

          task.messages = updatedMessages;
          task.tokenCount = totalTokens;
          task.lastActivityTime = Date.now();
          dbOperations.updateTask(task);
        };

        const closeSessionState = () => {
          session.isSubmitting = false;
          session.currentController = undefined;
          session.currentRun = undefined;
        };

        const sendError = (error: unknown) => {
          if (streamClosed) return;

          const errorMessage = toErrorMessage(error);
          streamClosed = true;
          saveFinalTaskState("failed", errorMessage);
          enqueueSse(controller, { type: "error", text: errorMessage });
          controller.close();
          closeSessionState();
        };

        const streamTimeout = setTimeout(() => {
          sendError(new Error("Agent stream timed out after 10 minutes"));
        }, 10 * 60 * 1000);

        const heartbeatInterval = setInterval(async () => {
          const timeSinceLastUpdate = Date.now() - lastUpdateTime;

          if (timeSinceLastUpdate <= 300000) return;

          clearInterval(heartbeatInterval);
          clearTimeout(streamTimeout);

          try {
            if (session.currentRun?.supports("cancel")) {
              await session.currentRun.cancel();
            }
          } catch (error) {
            console.warn("Failed to cancel hung run:", error);
          }

          sendError(new Error("Agent hung for 5 minutes with no updates. Task cancelled."));
        }, 5000);

        try {
          enqueueSse(controller, { type: "session", sessionId });

          const run = await agent.send(contextualMessage, {
            model: modelSelection,
            local: { force: false },
            onDelta: ({ update }) => {
              lastUpdateTime = Date.now();
              updateCount += 1;

              const updateResult = updateTaskFromDelta({
                update,
                task,
                currentUserMessage,
                currentAssistantMessage,
                totalTokens,
              });

              currentAssistantMessage = updateResult.currentAssistantMessage;
              totalTokens = updateResult.totalTokens;
              enqueueSse(controller, update as unknown as Record<string, unknown>);
            },
          });

          session.currentRun = run;

          for await (const event of run.stream()) {
            lastUpdateTime = Date.now();
            const legacyUpdate = sdkMessageToLegacyUpdate(event);

            if (legacyUpdate) {
              enqueueSse(controller, legacyUpdate);
            }
          }

          const result = await run.wait();
          clearTimeout(streamTimeout);
          clearInterval(heartbeatInterval);

          if (streamClosed) return;

          if (result.status === "finished") {
            saveFinalTaskState("completed");
            enqueueSse(controller, { type: "done" });
          } else if (result.status === "cancelled") {
            saveFinalTaskState("failed", "Agent run was cancelled");
            enqueueSse(controller, { type: "error", text: "Agent run was cancelled" });
          } else {
            saveFinalTaskState("failed", result.result || "Agent run failed");
            enqueueSse(controller, {
              type: "error",
              text: result.result || "Agent run failed",
            });
          }

          streamClosed = true;
          controller.close();
          closeSessionState();
          console.log("Stable SDK stream complete", { sessionId, updateCount });
        } catch (error) {
          clearTimeout(streamTimeout);
          clearInterval(heartbeatInterval);
          sendError(error);
        }
      },
      async cancel() {
        try {
          if (session.currentRun?.supports("cancel")) {
            await session.currentRun.cancel();
          }
        } catch (error) {
          console.warn("Failed to cancel run after client disconnect:", error);
        }

        session.isSubmitting = false;
        session.currentController = undefined;
        session.currentRun = undefined;
      },
    });

    return new Response(readableStream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      },
    });
  } catch (error) {
    if (sessionIdForCleanup && agentSessions.has(sessionIdForCleanup)) {
      const session = agentSessions.get(sessionIdForCleanup);
      if (session) {
        session.isSubmitting = false;
        session.currentController = undefined;
        session.currentRun = undefined;
      }
    }

    return Response.json({ error: toErrorMessage(error) }, { status: 500 });
  }
}

export async function GET() {
  return Response.json({
    activeSessions: agentSessions.size,
    sessions: Array.from(agentSessions.entries()).map(([id, session]) => ({
      id,
      workingDirectory: session.workingDirectory,
      lastAccess: new Date(session.lastAccess).toISOString(),
    })),
  });
}

export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    const sessionId = url.searchParams.get("sessionId");

    if (sessionId) {
      const session = agentSessions.get(sessionId);

      if (!session) {
        return Response.json(
          { success: false, message: "Session not found" },
          { status: 404 }
        );
      }

      if (session.currentController) {
        try {
          enqueueSse(session.currentController, {
            type: "error",
            text: "Session terminated by user",
          });
          session.currentController.close();
        } catch (error) {
          console.warn("Failed to close session stream:", error);
        }
      }

      agentSessions.delete(sessionId);
      await disposeSession(sessionId, session);

      return Response.json({
        success: true,
        message: `Session ${sessionId} terminated`,
      });
    }

    const sessions = Array.from(agentSessions.entries());
    agentSessions.clear();

    for (const [id, session] of sessions) {
      if (session.currentController) {
        try {
          enqueueSse(session.currentController, {
            type: "error",
            text: "All sessions terminated",
          });
          session.currentController.close();
        } catch (error) {
          console.warn(`Failed to close controller for ${id}:`, error);
        }
      }

      await disposeSession(id, session);
    }

    return Response.json({
      success: true,
      message: "All agent sessions terminated",
    });
  } catch (error) {
    return Response.json({ error: toErrorMessage(error) }, { status: 500 });
  }
}
