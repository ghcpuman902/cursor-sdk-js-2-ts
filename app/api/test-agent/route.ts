import { Agent, CursorAgentError, type InteractionUpdate } from "@cursor/sdk";

export const runtime = "nodejs";
export const maxDuration = 300;

const DEFAULT_MODEL = process.env.CURSOR_MODEL ?? "composer-2";
const encoder = new TextEncoder();

type TestAgentRequest = {
  message?: string;
  workingDirectory?: string;
};

const toErrorMessage = (error: unknown) => {
  if (error instanceof CursorAgentError) {
    return error.message;
  }

  if (error instanceof Error) {
    if (error.message.includes("NGHTTP2") || error.message.includes("HTTP2")) {
      return "Connection to Cursor API lost (HTTP/2 error). The agent may have timed out.";
    }

    return error.message;
  }

  return "Unknown error";
};

const enqueueSse = (
  controller: ReadableStreamDefaultController,
  update: InteractionUpdate | Record<string, unknown>
) => {
  controller.enqueue(encoder.encode(`data: ${JSON.stringify(update)}\n\n`));
};

export async function POST(req: Request) {
  const startTime = Date.now();

  try {
    const { message, workingDirectory }: TestAgentRequest = await req.json();

    if (!message) {
      return Response.json({ error: "Message is required" }, { status: 400 });
    }

    if (!workingDirectory) {
      return Response.json({ error: "Working directory is required" }, { status: 400 });
    }

    const apiKey = process.env.CURSOR_API_KEY;
    if (!apiKey) {
      return Response.json({ error: "CURSOR_API_KEY not configured" }, { status: 500 });
    }

    const agent = await Agent.create({
      apiKey,
      name: "SDK test agent",
      model: { id: DEFAULT_MODEL },
      local: { cwd: workingDirectory, settingSources: ["all"] },
    });

    const readableStream = new ReadableStream({
      async start(controller) {
        let streamClosed = false;
        let updateCount = 0;
        let textChunks = 0;
        let toolCallCount = 0;
        let currentRun: Awaited<ReturnType<typeof agent.send>> | null = null;

        const sendError = (error: unknown) => {
          if (streamClosed) return;

          streamClosed = true;
          enqueueSse(controller, {
            type: "error",
            text: toErrorMessage(error),
          });
          controller.close();
        };

        const streamTimeout = setTimeout(() => {
          sendError(new Error("Agent stream timed out after 5 minutes"));
        }, 5 * 60 * 1000);

        try {
          const run = await agent.send(message, {
            onDelta: ({ update }) => {
              updateCount += 1;

              if (update.type === "text-delta") {
                textChunks += 1;
              }

              if (update.type === "tool-call-started") {
                toolCallCount += 1;
              }

              if (updateCount % 10 === 0) {
                console.log(
                  `[Test Agent] Updates: ${updateCount}, text chunks: ${textChunks}, tool calls: ${toolCallCount}`
                );
              }

              enqueueSse(controller, update);
            },
          });
          currentRun = run;

          for await (const event of run.stream()) {
            if (event.type === "task" && event.text) {
              enqueueSse(controller, { type: "summary", summary: event.text });
            }

            if (event.type === "status" && event.status === "ERROR") {
              enqueueSse(controller, {
                type: "error",
                text: event.message || "Agent run failed",
              });
            }
          }

          const result = await run.wait();
          clearTimeout(streamTimeout);

          if (streamClosed) return;

          if (result.status === "finished") {
            const duration = Date.now() - startTime;
            console.log("[Test Agent] Complete", {
              updateCount,
              textChunks,
              toolCallCount,
              duration,
            });

            enqueueSse(controller, { type: "done" });
          } else {
            enqueueSse(controller, {
              type: "error",
              text: result.result || `Agent run ${result.status}`,
            });
          }

          streamClosed = true;
          controller.close();
        } catch (error) {
          clearTimeout(streamTimeout);
          sendError(error);
        } finally {
          if (currentRun?.supports("cancel") && currentRun.status === "running") {
            await currentRun.cancel();
          }

          await agent[Symbol.asyncDispose]();
        }
      },
      async cancel() {
        await agent[Symbol.asyncDispose]();
      },
    });

    return new Response(readableStream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (error) {
    return Response.json({ error: toErrorMessage(error) }, { status: 500 });
  }
}
