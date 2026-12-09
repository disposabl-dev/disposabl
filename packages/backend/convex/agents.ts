import { Agent, stepCountIs } from "@convex-dev/agent";
import { convexGateway } from "@convex-dev/ai-sdk-provider";
import { ToolLoopAgent, type LanguageModel } from "ai";
import { components } from "./_generated/api";
import { env } from "./_generated/server";
import { bashTool } from "./bashTool";

/**
 * Chat agent (Muse Ember 1.1). System prompt is exactly one line by
 * design — sandbox/build instructions belong to the future Ember
 * worker agent and its per-chunk prompts, not here. Override the
 * model with `npx convex env set EMBER_MODEL_ID <gateway-slug>`.
 *
 * Execution: `chatAgent.streamText(...)` runs the Vercel AI SDK
 * `streamText` tool loop under the hood (model -> tool calls -> model,
 * up to `stopWhen`), while the component persists every step and
 * streams deltas to subscribed clients — the officially supported way
 * to run a tool-loop agent against Convex threads. A raw
 * `ToolLoopAgent` cannot persist/reactively stream deltas, so it is
 * used where no persistence is needed (the title agent below).
 * `stopWhen: stepCountIs(20)` mirrors `ToolLoopAgent`'s default and
 * bounds the tool loop (the Boat bash tool is why a bound
 * matters).
 */
/** Gateway model slug for chat (override with EMBER_MODEL_ID). */
export const CHAT_MODEL_ID = env.EMBER_MODEL_ID ?? "meta/muse-ember-1.1:free";

/** Gateway model slug for titles (override with TITLE_MODEL_ID). */
export const TITLE_MODEL_ID =
  env.TITLE_MODEL_ID ?? env.EMBER_MODEL_ID ?? "meta/muse-ember-1.1:free";

export const chatAgent = new Agent(components.agent, {
  name: "chat",
  // Default model for the singleton (message saving etc. never
  // generates). Actual generation passes a per-call override —
  // `ai.languageModel(ctx, { userId, model: CHAT_MODEL_ID })` in
  // threads.streamResponse — so spend is metered per user by the
  // ai-budget component. See convex/ai.ts.
  languageModel: convexGateway(CHAT_MODEL_ID),
  // Bash tool backed by the chat's Boat sandbox (@boatdev/convex
  // component): created/resumed at generation start and stopped
  // (snapshotted) at the end in threads/index.ts — see there.
  tools: { bash: bashTool },
  instructions:
    "You are the Disposabl Sandboxer assistant. Reply clearly and concisely. You have a bash tool that runs shell commands in this chat's persistent Boat sandbox (a real isolated Ubuntu VM, created or resumed for this reply and stopped — snapshotted — afterwards, so files persist across messages in this chat; shell working directory resets between calls — use absolute paths or chain commands with &&).",
  stopWhen: stepCountIs(20),
});

/**
 * Title agent (Ember 1.1 by default): a plain Vercel AI SDK `ToolLoopAgent`,
 * executed directly with `.generate()` — it writes nothing to any
 * thread. `sendMessage` schedules it once, only when a send creates a
 * new thread, and patches the returned title onto that thread.
 * Override the model with `npx convex env set TITLE_MODEL_ID <slug>`.
 */
export function createChatTitleAgent(
  model: LanguageModel = convexGateway(TITLE_MODEL_ID),
) {
  return new ToolLoopAgent({
    id: "chat-title",
    // Per-call: threads.generateTitle passes the metered per-user
    // model (`meteredModel` in convex/ai.ts) so title spend is
    // included in the user's API cost total. The default keeps the
    // plain gateway model for any unmetered caller.
    model,
    instructions:
      "You write chat titles. Reply with only a short title for the user's first message: 3 to 7 words, plain text, no quotes, no surrounding punctuation, no explanation.",
  });
}
