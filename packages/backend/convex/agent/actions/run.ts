"use node";

import { createHash, randomBytes } from "node:crypto";
import { v } from "convex/values";
import { siteOrigin } from "../../../../disposabl-kit/server/authSettings";
import { internal } from "../../_generated/api";
import { internalAction, type ActionCtx } from "../../_generated/server";
import type { Id } from "../../_generated/dataModel";
import { connectionLinkLifetime } from "../../connections/validators";
import { decryptConvexToken } from "../../connections/actions/crypto";
import { turnArgs } from "../validators";
import { BoatError, boat, getSandbox, interrupt, readySandbox, runPrompt, sandboxHydrating, sandboxRef } from "./boat";
import { mintGithubAccess } from "./credentials";
import { clearWorkspace, defaultR2BaseUrl, installWorkspace } from "./workspace";

const state = internal.agent.internal;
const connectionCheckDelay = 5_000;
type TurnRef = { userId: Id<"users">; messageId: string };
type BoatTool = { name?: string; type?: string; result?: { content?: unknown } };
type BoatEvent = { id: string; timestamp: number; type: string; data?: { content?: unknown; tools?: BoatTool[] } };

function summarizeActivity(events: BoatEvent[]): string | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const tools = events[i].data?.tools;
    if (!Array.isArray(tools) || tools.length === 0) continue;
    const last = tools.at(-1);
    let command = "";
    if (typeof last?.result?.content === "string") {
      try {
        const parsed = JSON.parse(last.result.content) as { command?: string; description?: string; type?: string };
        command = parsed.command ?? parsed.description ?? "";
      } catch {
        command = "";
      }
    }
    if (/create-disposabl-app/.test(command)) return "Scaffolding app";
    if (/git push/.test(command)) return "Pushing to GitHub";
    if (/gh (run|pr|workflow)/.test(command)) return "Checking CI build";
    if (/disposabl-preview|convex deploy/.test(command)) return "Deploying Convex preview";
    if (/web-build|exact\.mjs web/.test(command)) return "Building web app";
    if (/bun test|exact\.mjs test|exact test|playwright/.test(command)) return "Running tests";
    if (/bun install|bun add/.test(command)) return "Installing packages";
    if (/git (add|commit|status|diff)/.test(command)) return "Committing changes";
    if (command) return "Running command";
    return "Editing files";
  }
  return undefined;
}

async function finish(ctx: ActionCtx, ref: TurnRef, sandboxId?: string, text?: string, cursor?: string) {
  await ctx.runMutation(state.update, { ...ref, cursor, text, delay: 0, finish: true });
  if (sandboxId) await clearWorkspace(ctx, sandboxRef(ref.userId), ref.messageId).catch(() => {});
  return null;
}

export const processTurn = internalAction({
  args: turnArgs,
  returns: v.null(),
  handler: async (ctx, ref): Promise<null> => {
    const turn = await ctx.runQuery(state.getTurn, ref);
    if (!turn || turn.deadline <= Date.now()) return null;
    const sandbox = sandboxRef(ref.userId);
    let sandboxId: string | undefined;
    try {
      if (turn.prompt || turn.cancelled) sandboxId = (await getSandbox(ctx, sandbox))?.sandboxId;
      if (turn.cancelled) {
        if (sandboxId && turn.prompt) await interrupt(sandboxId, turn.prompt.conversationId);
        return await finish(ctx, ref, sandboxId, "Stopped by user.");
      }
      if (!turn.prompt) {
        const { github, convex } = await ctx.runQuery(internal.connections.internal.status, { userId: ref.userId });
        const provider = !github.connected ? "github" : !convex.connected ? "convex" : null;
        if (provider) {
          const now = Date.now();
          const pending = turn.waitingForConnection;
          if (pending?.provider === provider && pending.expiresAt > now) {
            await ctx.runMutation(state.update, { ...ref, delay: connectionCheckDelay });
            return null;
          }
          const { url } = await ctx.runAction(internal.connections.actions.oauth.start, { userId: ref.userId, provider });
          const label = provider === "github" ? "GitHub" : "Convex";
          await ctx.runMutation(state.update, {
            ...ref,
            text: `[Connect ${label}](${url}). Disposabl will continue with your prompt once your providers are connected.`,
            waitingForConnection: { provider, expiresAt: now + connectionLinkLifetime },
            delay: connectionCheckDelay,
          });
          return null;
        }
        const conversation = await ctx.runQuery(state.getConversation, ref);
        if (!conversation) return null;
        const origin = siteOrigin();
        const userConnection = await ctx.runQuery(state.getUserConnection, { userId: ref.userId });
        const convexToken = userConnection?.convex
          ? decryptConvexToken(userConnection.convex.accessToken, ref.userId, userConnection.convex.teamId)
          : undefined;
        const githubAccess = userConnection?.github
          ? await mintGithubAccess(userConnection.github).catch(() => undefined)
          : undefined;
        const extraEnv: Record<string, string> = {
          EXACT_R2_BASE_URL: defaultR2BaseUrl,
          ...(convexToken ? { CONVEX_ACCESS_TOKEN: convexToken } : {}),
          ...(githubAccess ? { GH_TOKEN: githubAccess.token, GITHUB_TOKEN: githubAccess.token } : {}),
        };
        await ctx.runMutation(state.setSandboxPhase, { ...ref, phase: "starting" });
        sandboxId = await readySandbox(ctx, sandbox, origin, extraEnv);
        const hydrating = await sandboxHydrating(sandboxId);
        await ctx.runMutation(state.setSandboxPhase, { ...ref, phase: hydrating ? "restoring" : "preparing" });
        const token = "dsp_sandbox_" + randomBytes(32).toString("hex");
        const tokenHash = createHash("sha256").update(token).digest("hex");
        const expiresAt = await ctx.runMutation(state.authorize, { ...ref, tokenHash });
        if (!expiresAt) {
          return await finish(ctx, ref, sandboxId, "Stopped by user.");
        }
        const { repository, history, prompt: userPrompt } = conversation;
        const directory = await installWorkspace(
          ctx, sandbox, { origin, token, expiresAt, turnId: ref.messageId }, turn.threadId, turn.appSlug, repository,
          { convexToken, github: githubAccess, r2BaseUrl: defaultR2BaseUrl },
        );
        const current = await ctx.runQuery(state.getTurn, ref);
        if (!current || current.cancelled) return await finish(ctx, ref, sandboxId, "Stopped by user.");
        const earlySteers = await ctx.runMutation(state.takePendingSteers, ref);
        const steerBlock = earlySteers.length ? `\nAdditional follow-up instructions from the user:\n${earlySteers.join("\n")}` : "";
        const prompt = await runPrompt(sandboxId, `Work in ${directory}. ${repository ? `The repository ${repository} is linked.` : ""}
Source "$HOME/.local/share/exact-r2-kit/env.sh" and export PATH="$HOME/.local/bin:$PATH" before running commands (Exact SDK and R2 web tools are pre-cached there). Read and follow the Disposabl build skill at https://raw.githubusercontent.com/disposabl-dev/create-disposabl-app/main/packages/skills/disposabl-build-app/SKILL.md. Use disposabl, Git, gh, and Convex (~/.convex/config.json, CONVEX_ACCESS_TOKEN, and disposabl-preview) with the sessions already supplied by Disposabl.
Fast workflow: only enable the platforms the user explicitly asked for in \`--platforms\` (e.g., "on ios" -> \`--platforms ios\`; "mac and ios" -> \`--platforms macos,ios\`; "web app" -> \`--platforms web\`; \`web\` is always included automatically). If the user asks for an app or game without naming platforms, default to \`--platforms android,ios\` — never enable \`macos\`, \`linux\`, \`windows\`, \`cli\`, \`api\`, \`mcp\`, or plugins unless asked. Build apps and games using Exact Contract + Canvas2D (standard \`app.contract\` + TypeScript) — do NOT enable \`"game"\` in \`app.json\` or add custom Rust/Swift/Kotlin native modules unless explicitly asked, so CI ships via fast repack + OTAs. For touch games, use separate \`box\` controls with \`touch-action="none"\` and \`pointerdown\`/\`pointermove\`/\`pointerup\`/\`pointercancel\` tracking independent \`pointerId\`s for movement vs jump/fire so simultaneous multi-touch always works on mobile web and iOS. Verify web (\`bun exact.mjs web-build\`) and backend/tests locally in Boat, then push to \`main\` so GitHub Actions builds and publishes only the enabled platforms — do NOT compile native binaries locally inside Boat.
Send a brief one-sentence progress update before starting, after scaffolding, before verifying web/tests, and when pushing to GitHub Actions.
Earlier conversation for context:
${JSON.stringify(history)}
Current user request:
${userPrompt}${steerBlock}`);
        await ctx.runMutation(state.update, { ...ref, prompt: { promptId: prompt.promptId, conversationId: prompt.conversationId }, delay: 0 });
        return null;
      }

      if (!sandboxId) return await finish(ctx, ref, undefined, "The coding sandbox is no longer available.");
      if (turn.pendingSteers?.length) {
        await ctx.scheduler.runAfter(0, internal.agent.actions.run.steerTurn, ref);
      }
      const hydrating = turn.sandboxPhase === "restoring" && await sandboxHydrating(sandboxId);
      if (turn.sandboxPhase === "restoring" && !hydrating) {
        await ctx.runMutation(state.setSandboxPhase, { ...ref, phase: "preparing" });
      }
      const result: { done: boolean; status: string } = await boat.promptStatus(ctx, { ...sandbox, promptId: turn.prompt.promptId });
      const page = await boat.events(ctx, { ...sandbox, conversation: turn.prompt.conversationId, cursor: turn.cursor });
      // Boat can replay earlier events when a prompt finishes. Keep the cursor moving forward.
      const after = turn.cursor ? Buffer.from(turn.cursor, "base64url").toString() : "";
      const events = (page.events as BoatEvent[]).filter(event => `${event.timestamp}:${event.id}` > after);
      const last = events.at(-1);
      const cursor = last ? page.nextCursor ?? Buffer.from(`${last.timestamp}:${last.id}`).toString("base64url") : turn.cursor;
      const text = events.flatMap(event => event.type === "response" && typeof event.data?.content === "string"
        ? [event.data.content] : []).join("\n\n");
      const activity = text ? "" : summarizeActivity(events) || undefined;
      // Boat can publish the response after reporting the prompt as finished.
      const finishedAt = result.done && !turn.pendingSteers?.length ? turn.finishedAt ?? Date.now() : undefined;
      const hasResponse = turn.size > 0 || text.length > 0;
      if (finishedAt && !page.nextCursor && (hasResponse || result.status !== "finished" || Date.now() - finishedAt >= 30_000)) {
        const latest = await ctx.runQuery(state.getTurn, ref);
        if (latest?.pendingSteers?.length) {
          await ctx.runMutation(state.update, { ...ref, cursor, text, activity, delay: 500 });
          return null;
        }
        const note = result.status === "failed" ? "The coding agent reported an error." : "";
        return await finish(ctx, ref, sandboxId, [text, note].filter(Boolean).join("\n\n"), cursor);
      }
      const pollDelay = page.nextCursor ? 0 : hydrating ? 2_500 : (events.length > 0 || text.length > 0) ? 750 : 1_500;
      await ctx.runMutation(state.update, { ...ref, cursor, text, activity, finishedAt, delay: pollDelay });
      return null;
    } catch (error) {
      if (turn.prompt) {
        await ctx.runMutation(state.update, { ...ref, delay: 3_000 });
        return null;
      }
      const code = error instanceof BoatError ? error.code : undefined;
      return await finish(ctx, ref, sandboxId, code === "unsafe_environment" ? "The sandbox needs a Boat environment with proxied AI access."
        : code === "disposabl_session_unavailable" ? "The coding sandbox could not activate its Disposabl session. Send another message to retry."
        : code === "provider_not_configured" || code === "ultrafast_not_supported" ? "Codex Ultrafast is unavailable in Boat."
        : "The coding agent could not start. Send another message to try again.");
    }
  },
});

export const steerTurn = internalAction({
  args: turnArgs,
  returns: v.null(),
  handler: async (ctx, ref): Promise<null> => {
    const turn = await ctx.runQuery(state.getTurn, ref);
    if (!turn || turn.cancelled || !turn.prompt || !turn.pendingSteers?.length) return null;
    const sandboxId = (await getSandbox(ctx, sandboxRef(ref.userId)))?.sandboxId;
    if (!sandboxId) return null;
    const steers = await ctx.runMutation(state.takePendingSteers, ref);
    if (!steers.length) return null;
    const steerText = steers.join("\n\n");
    const conversationId = turn.prompt.conversationId;
    let prompt;
    try {
      prompt = await runPrompt(sandboxId, steerText, conversationId);
    } catch {
      await interrupt(sandboxId, conversationId).catch(() => {});
      prompt = await runPrompt(sandboxId, steerText, conversationId);
    }
    await ctx.runMutation(state.setPrompt, {
      ...ref,
      prompt: { promptId: prompt.promptId, conversationId: prompt.conversationId || conversationId },
    });
    return null;
  },
});

export const expire = internalAction({
  args: turnArgs,
  returns: v.null(),
  handler: async (ctx, ref): Promise<null> => {
    const turn = await ctx.runQuery(state.getTurn, ref);
    if (!turn) return null;
    const sandboxId = (await getSandbox(ctx, sandboxRef(ref.userId)))?.sandboxId;
    if (sandboxId && turn.prompt) await interrupt(sandboxId, turn.prompt.conversationId).catch(() => {});
    return await finish(ctx, ref, sandboxId, turn.cancelled ? "Stopped by user." : "The coding agent timed out.");
  },
});
