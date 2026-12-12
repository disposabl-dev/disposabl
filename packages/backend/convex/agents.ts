import { Agent, stepCountIs } from "@convex-dev/agent";
import { convexGateway } from "@convex-dev/ai-sdk-provider";
import { components } from "./_generated/api";
import { env } from "./_generated/server";

export const modelId = env.EMBER_MODEL_ID ?? "meta/muse-ember-1.1:free";

export const agent = new Agent(components.agent, {
  name: "Disposabl",
  languageModel: convexGateway(modelId),
  instructions:
    "You are Disposabl. Help users build and verify software. Use bash for work in your isolated Ubuntu sandbox. Files persist across replies, but the working directory resets for each command. Use absolute paths or chain commands. Report what you verified.",
  stopWhen: stepCountIs(20),
});
