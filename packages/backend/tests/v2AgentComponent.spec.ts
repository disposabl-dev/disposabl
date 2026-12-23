import { describe, expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { components } from "../convex/_generated/api";
import schema from "../convex/schema";
import agentV2Schema from "../convex/v2/components/agent/schema";

const modules = import.meta.glob([
  "../convex/**/*.{ts,js}",
  "!../convex/components/**",
  "!../convex/v2/components/**",
]);
const agentV2Modules = import.meta.glob("../convex/v2/components/agent/**/*.{ts,js}");

describe("v2 local agent component", () => {
  test("exposes empty getMessages, sendMessage, and stopMessage placeholders", async () => {
    const t = convexTest(schema, modules);
    t.registerComponent("agentV2", agentV2Schema, agentV2Modules);

    const results = await t.run(async (ctx) => ({
      messages: await ctx.runQuery(components.agentV2.lib.getMessages, { userId: "u1" }),
      sent: await ctx.runMutation(components.agentV2.lib.sendMessage, {
        userId: "u1",
        message: "hi",
      }),
      stopped: await ctx.runMutation(components.agentV2.lib.stopMessage, { userId: "u1" }),
    }));

    expect(results.messages).toEqual([]);
    expect(results.sent).toEqual({ userMessageId: "", steered: false });
    expect(results.stopped).toBe(false);
  });
});
