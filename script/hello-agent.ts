#!/usr/bin/env node

// Demo using the stable @cursor/sdk package.
// Usage:
//   CURSOR_API_KEY=your_key pnpm exec tsx script/hello-agent.ts "Say hi"

import {
  Agent,
  CursorAgentError,
  type SDKMessage,
  type SDKToolUseMessage,
} from "@cursor/sdk";

const renderToolCall = (event: SDKToolUseMessage) => {
  const details = [
    event.name,
    event.status,
    event.truncated?.args ? "args truncated" : undefined,
    event.truncated?.result ? "result truncated" : undefined,
  ].filter(Boolean);

  console.log(`\n[tool] ${details.join(" | ")}`);

  if (event.args) {
    console.log(`  args: ${JSON.stringify(event.args).slice(0, 300)}`);
  }

  if (event.result) {
    console.log(`  result: ${JSON.stringify(event.result).slice(0, 300)}`);
  }
};

const renderEvent = (event: SDKMessage) => {
  switch (event.type) {
    case "assistant":
      for (const block of event.message.content) {
        if (block.type === "text") {
          process.stdout.write(block.text);
        }
      }
      break;
    case "thinking":
      process.stderr.write(`[thinking] ${event.text}\n`);
      break;
    case "tool_call":
      renderToolCall(event);
      break;
    case "status":
      if (event.status !== "FINISHED") {
        console.error(`[status] ${event.status}${event.message ? ` ${event.message}` : ""}`);
      }
      break;
    case "task":
      if (event.text || event.status) {
        console.error(`[task] ${[event.status, event.text].filter(Boolean).join(" ")}`);
      }
      break;
    default:
      break;
  }
};

const main = async () => {
  const prompt = process.argv[2] ?? "Explain this project in one paragraph.";
  const model = process.env.CURSOR_MODEL ?? "composer-2";
  const apiKey = process.env.CURSOR_API_KEY;

  if (!apiKey) {
    throw new Error("Missing CURSOR_API_KEY. Export CURSOR_API_KEY to run this demo.");
  }

  await using agent = await Agent.create({
    apiKey,
    name: "Multi-Repo Agent Manager demo",
    model: { id: model },
    local: { cwd: process.cwd(), settingSources: ["all"] },
  });

  const run = await agent.send(prompt);

  for await (const event of run.stream()) {
    renderEvent(event);
  }

  const result = await run.wait();
  console.log(`\n[done] ${result.status}`);
};

main().catch((error) => {
  if (error instanceof CursorAgentError) {
    console.error(`\nAgent Error: ${error.message}`);
  } else {
    console.error("Demo error:", error);
  }

  process.exit(1);
});
