"use node";

import { createHash, randomBytes } from "node:crypto";
import { v } from "convex/values";
import { siteOrigin } from "../../../../disposabl-kit/server/authSettings";
import { internal } from "../../_generated/api";
import { env, internalAction, type ActionCtx } from "../../_generated/server";
import type { Id } from "../../_generated/dataModel";
import { connectionLinkLifetime } from "../../connections/validators";
import { decryptConvexToken } from "../../connections/actions/crypto";
import { turnArgs } from "../validators";
import {
  BoatError,
  boat,
  getSandbox,
  interrupt,
  interruptSubqRun,
  pollSubqRun,
  readySandbox,
  runPrompt,
  runSubqPrompt,
  sandboxHydrating,
  sandboxRef,
  type SubqPollEvent,
} from "./boat";
import { mintGithubAccess } from "./credentials";
import { clearWorkspace, defaultR2BaseUrl, installWorkspace, skillsV5Dir } from "./workspace";

const state = internal.agent.internal;
const connectionCheckDelay = 5_000;
const gameCacheWarmupBudget = 40_000;
type TurnRef = { userId: Id<"users">; messageId: string };
type BoatEvent = SubqPollEvent;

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

async function finish(ctx: ActionCtx, ref: TurnRef, sandbox?: ReturnType<typeof sandboxRef>, text?: string, cursor?: string) {
  try {
    await ctx.runMutation(state.update, { ...ref, cursor, text, delay: 0, finish: true });
  } catch (error) {
    if (sandbox?.key === `workspace-turn-${ref.messageId}`) {
      await ctx.scheduler.runAfter(0, internal.boat.agentPair.close, { ...ref, attempt: 0 });
    }
    throw error;
  }
  if (sandbox) await clearWorkspace(ctx, sandbox, ref.messageId).catch(() => {});
  return null;
}

function buildAgentPrompt(
  directory: string,
  repository: string | undefined,
  history: Array<{ role: string; text: string }>,
  userPrompt: string,
  steerBlock: string,
  isSubq: boolean,
  useV5Skills: boolean,
  pairedBoat: boolean,
) {
  const deviceInstructions = pairedBoat
    ? "Use disposabl-device status to start Android and iPhone testing when needed. It waits for live device readiness. Run disposabl-device android adb install <apk>, disposabl-device iphone-duo sim install <app.tar.gz>, then the corresponding adb or sim commands to open, inspect, and interact with the app. Save visual evidence with disposabl-device android screenshot <file.png> or disposabl-device iphone-duo sim screenshot -o <file.png>."
    : "Local Android Emulator (emulator-5558) and iPhone Duo (disposabl-duo) start automatically. Check disposabl-device status, then use disposabl-device android adb or disposabl-device iphone-duo sim to install and verify apps.";
  if (useV5Skills) {
    return `Work in ${directory}. ${repository ? `The repository ${repository} is linked.` : ""}
Source "$HOME/.local/share/exact-r2-kit/env.sh" and export PATH="$HOME/.local/bin:$PATH" before running commands (Exact SDK and R2 web tools are pre-cached there).
The latest Disposabl Skills v5 suite is pre-installed in ${skillsV5Dir} (and in ~/.codex/skills and ~/.agents/skills):
- disposabl-build-app/SKILL.md
- disposabl-studio/SKILL.md
- disposabl-taste-brand/SKILL.md
- disposabl-product-craft/SKILL.md
- disposabl-pricing-monetization/SKILL.md
- disposabl-gtm-growth/SKILL.md
- disposabl-game-studio/SKILL.md
- disposabl-visual-qa/SKILL.md
- disposabl-cicd/SKILL.md
- disposabl-verify-preview/SKILL.md
Read ALL applicable Skills v5 SKILL.md files from ${skillsV5Dir} BEFORE writing code, copy all 10 skill folders into .agents/skills/ and .claude/skills/ inside the app repository, and follow every v5 law strictly (Calm Budget, server-enforced workspace isolation, immutable shares table, honest seeds, real execution, Subtraction Pass, Calm Meter audit, and 4-step deploy proof). Do NOT fetch older skills from GitHub main.
Use disposabl, Git, gh, and Convex (~/.convex/config.json, CONVEX_ACCESS_TOKEN, and disposabl-preview) with the sessions already supplied by Disposabl.
${deviceInstructions}
Platform selection: only enable the platforms the user explicitly asked for in \`--platforms\` (e.g., "on ios" -> \`--platforms ios\`; "mac and ios" -> \`--platforms macos,ios\`; "web app" -> \`--platforms web\`; \`web\` is always included automatically). If the user asks for an app without naming platforms, default to \`--platforms android,ios\`. For previews / PRs / exploratory fixes, create a worktree + branch and open a same-repo PR so GitHub Actions deploys the preview and updates Disposabl automatically (see \`disposabl-cicd/SKILL.md\`). Verify the deployed behavior and attach evidence for the PR revision using \`disposabl-verify-preview/SKILL.md\`. For production releases, verify web (\`bun exact.mjs forma check .\`, \`bun exact.mjs contract build app.contract\`, \`bun exact.mjs web-build\`, \`bun exact.mjs test web\`, \`bun exact.mjs verify web\`) and backend typecheck/lint locally in Boat, then push to \`main\` so GitHub Actions builds and publishes the enabled platforms — do NOT compile iOS/macOS/Android native binaries locally inside Boat.
Send a brief one-sentence progress update before starting, after scaffolding, before verifying web/tests, and when pushing to GitHub Actions.
Earlier conversation for context:
${JSON.stringify(history)}
Current user request:
${userPrompt}${steerBlock}`;
  }
  return `Work in ${directory}. ${repository ? `The repository ${repository} is linked.` : ""}
Source "$HOME/.local/share/exact-r2-kit/env.sh" and export PATH="$HOME/.local/bin:$PATH" before running commands (Exact SDK and R2 web tools are pre-cached there). ${isSubq ? "This run has skills disabled. Do not open, fetch, or follow skill files, including any provided by the generator." : "Read and follow the Disposabl build skill at https://raw.githubusercontent.com/disposabl-dev/create-disposabl-app/main/packages/skills/disposabl-build-app/SKILL.md."} Use disposabl, Git, gh, and Convex (~/.convex/config.json, CONVEX_ACCESS_TOKEN, and disposabl-preview) with the sessions already supplied by Disposabl.
${deviceInstructions}
Fast workflow: only enable the platforms the user explicitly asked for in \`--platforms\` (e.g., "on ios" -> \`--platforms ios\`; "mac and ios" -> \`--platforms macos,ios\`; "web app" -> \`--platforms web\`; \`web\` is always included automatically). If the user asks for an app or game without naming platforms, default to \`--platforms android,ios\` — never enable \`macos\`, \`linux\`, \`windows\`, \`cli\`, \`api\`, \`mcp\`, or plugins unless asked. Build apps and games using Exact Contract + Canvas2D (standard \`app.contract\` + TypeScript) — do NOT enable \`"game"\` in \`app.json\` or add custom Rust/Swift/Kotlin native modules unless explicitly asked, so CI ships via fast repack + OTAs. For touch games, use separate \`box\` controls with \`touch-action="none"\` and \`pointerdown\`/\`pointermove\`/\`pointerup\`/\`pointercancel\` tracking independent \`pointerId\`s for movement vs jump/fire so simultaneous multi-touch always works on mobile web and iOS. For previews and exploratory fixes, open a same-repo PR from an isolated worktree and verify the deployed behavior. For production releases, verify web (\`bun exact.mjs web-build\`) and backend/tests locally in Boat, then push to \`main\` so GitHub Actions builds and publishes only the enabled platforms — do NOT compile native binaries locally inside Boat.
Send a brief one-sentence progress update before starting, after scaffolding, before verifying web/tests, and when pushing to GitHub Actions.
Earlier conversation for context:
${JSON.stringify(history)}
Current user request:
${userPrompt}${steerBlock}`;
}

export const processTurn = internalAction({
  args: turnArgs,
  returns: v.null(),
  handler: async (ctx, ref): Promise<null> => {
    const turn = await ctx.runQuery(state.getTurn, ref);
    if (!turn || turn.deadline <= Date.now()) return null;
    const isSubq = turn.model === "subq-savant-1.4";
    const useV5Skills = isSubq && turn.useSkills !== false;
    const sandbox = sandboxRef(ref.userId, turn.sandboxKey);
    let sandboxId: string | undefined;
    try {
      if (turn.prompt || turn.cancelled) sandboxId = (await getSandbox(ctx, sandbox))?.sandboxId;
      if (turn.cancelled) {
        if (sandboxId && turn.prompt) {
          if (isSubq) await interruptSubqRun(ctx, sandbox, turn.prompt.promptId);
          else await interrupt(sandboxId, turn.prompt.conversationId);
        }
        return await finish(ctx, ref, sandboxId ? sandbox : undefined, "Stopped by user.");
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
          // Parallel builds share one account connection flow per provider.
          const url = turn.sandboxKey ? new URL("/connections", siteOrigin()).href
            : (await ctx.runAction(internal.connections.actions.oauth.start, { userId: ref.userId, provider })).url;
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
        const subqApiKey = isSubq ? env.SUBQ_API_KEY?.trim() : undefined;
        if (isSubq && !subqApiKey) {
          throw new BoatError("subq_not_configured");
        }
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
        const sandboxStartedAt = Date.now();
        await ctx.runMutation(state.setSandboxPhase, { ...ref, phase: "starting" });
        if (turn.pairedBoat) {
          const registered = await ctx.runMutation(internal.boat.agentPair.register, ref);
          if (!registered) return await finish(ctx, ref, undefined, "Stopped by user.");
        }
        sandboxId = await readySandbox(ctx, sandbox, origin, extraEnv, Boolean(turn.pairedBoat));
        const hydrating = await sandboxHydrating(sandboxId);
        await ctx.runMutation(state.setSandboxPhase, { ...ref, phase: hydrating ? "restoring" : "preparing" });
        const token = "dsp_sandbox_" + randomBytes(32).toString("hex");
        const tokenHash = createHash("sha256").update(token).digest("hex");
        const expiresAt = await ctx.runMutation(state.authorize, { ...ref, tokenHash });
        if (!expiresAt) {
          return await finish(ctx, ref, sandbox, "Stopped by user.");
        }
        const { repository, history, prompt: userPrompt } = conversation;
        const directory = await installWorkspace(
          ctx, sandbox, { origin, token, expiresAt, turnId: ref.messageId }, turn.threadId, turn.appSlug, repository,
          {
            convexToken,
            github: githubAccess,
            installSkills: !isSubq || useV5Skills,
            ...(subqApiKey ? { subq: { apiKey: subqApiKey, baseUrl: env.SUBQ_BASE_URL?.trim() } } : {}),
            r2BaseUrl: defaultR2BaseUrl,
            pairedBoat: turn.pairedBoat,
          },
        );
        const current = await ctx.runQuery(state.getTurn, ref);
        if (!current || current.cancelled) return await finish(ctx, ref, sandbox, "Stopped by user.");
        const earlySteers = await ctx.runMutation(state.takePendingSteers, ref);
        const steerBlock = earlySteers.length ? `\nAdditional follow-up instructions from the user:\n${earlySteers.join("\n")}` : "";
        const fullPrompt = buildAgentPrompt(directory, repository, history, userPrompt, steerBlock, isSubq, useV5Skills, Boolean(turn.pairedBoat));
        if (!await ctx.runMutation(state.markWorkStarted, ref)) {
          return await finish(ctx, ref, sandbox, "Stopped by user.");
        }
        const prompt = isSubq
          ? await runSubqPrompt(ctx, sandbox, {
            runId: `subq_${Date.now()}_${randomBytes(4).toString("hex")}`,
            cwd: directory,
            prompt: fullPrompt,
            useSkills: useV5Skills,
          })
          : await runPrompt(sandboxId, fullPrompt);
        await ctx.runMutation(state.update, { ...ref, prompt: { promptId: prompt.promptId, conversationId: prompt.conversationId }, delay: 0 });
        if (Date.now() - sandboxStartedAt <= gameCacheWarmupBudget) {
          await boat.spawn(ctx, { ...sandbox, command: 'nice -n 10 "$HOME/.local/bin/exact" --prefetch-game-cache' }).catch(() => {});
        }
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

      let done: boolean;
      let status: string;
      let rawEvents: BoatEvent[];
      let nextCursor: string | null;

      if (isSubq) {
        const polled = await pollSubqRun(ctx, sandbox, turn.prompt.promptId, turn.cursor);
        if (polled.codexThreadId && polled.codexThreadId !== turn.prompt.conversationId) {
          await ctx.runMutation(state.setPrompt, {
            ...ref,
            prompt: { promptId: turn.prompt.promptId, conversationId: polled.codexThreadId },
          });
        }
        done = polled.done;
        status = polled.status;
        rawEvents = polled.events;
        nextCursor = polled.nextCursor;
      } else {
        const result: { done: boolean; status: string } = await boat.promptStatus(ctx, { ...sandbox, promptId: turn.prompt.promptId });
        const page = await boat.events(ctx, { ...sandbox, conversation: turn.prompt.conversationId, cursor: turn.cursor });
        done = result.done;
        status = result.status;
        rawEvents = page.events as BoatEvent[];
        nextCursor = page.nextCursor;
      }

      const after = turn.cursor ? Buffer.from(turn.cursor, "base64url").toString() : "";
      const events = rawEvents.filter(event => `${event.timestamp}:${event.id}` > after);
      const last = events.at(-1);
      const cursor = last ? nextCursor ?? Buffer.from(`${last.timestamp}:${last.id}`).toString("base64url") : turn.cursor;
      const text = events.flatMap(event =>
        (event.type === "response" || (isSubq && event.type === "error")) && typeof event.data?.content === "string"
          ? [event.type === "error" ? `Error: ${event.data.content}` : event.data.content]
          : [],
      ).join("\n\n");
      const activity = text ? "" : summarizeActivity(events) || undefined;
      const finishedAt = done && !turn.pendingSteers?.length ? turn.finishedAt ?? Date.now() : undefined;
      const hasResponse = turn.size > 0 || text.length > 0;
      const graceMs = isSubq ? 10_000 : 30_000;
      if (finishedAt && !nextCursor && (hasResponse || status !== "finished" || Date.now() - finishedAt >= graceMs)) {
        const latest = await ctx.runQuery(state.getTurn, ref);
        if (latest?.pendingSteers?.length) {
          await ctx.runMutation(state.update, { ...ref, cursor, text, activity, delay: 500 });
          return null;
        }
        const note = status === "failed" ? "The coding agent reported an error." : "";
        return await finish(ctx, ref, sandbox, [text, note].filter(Boolean).join("\n\n"), cursor);
      }
      const pollDelay = nextCursor ? 0 : hydrating ? 2_500 : (events.length > 0 || text.length > 0) ? (isSubq ? 1_000 : 750) : (isSubq ? 2_000 : 1_500);
      await ctx.runMutation(state.update, { ...ref, cursor, text, activity, finishedAt, delay: pollDelay });
      return null;
    } catch (error) {
      if (turn.prompt) {
        await ctx.runMutation(state.update, { ...ref, delay: 3_000 });
        return null;
      }
      const code = error instanceof BoatError ? error.code : undefined;
      return await finish(ctx, ref, sandboxId ? sandbox : undefined, code === "unsafe_environment" ? "The sandbox needs a Boat environment with proxied AI access."
        : code === "disposabl_session_unavailable" ? "The coding sandbox could not activate its Disposabl session. Send another message to retry."
        : code === "subq_not_configured" ? "SUBQ_API_KEY is not configured in Convex."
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
    const isSubq = turn.model === "subq-savant-1.4";
    const sandbox = sandboxRef(ref.userId, turn.sandboxKey);
    const sandboxId = (await getSandbox(ctx, sandbox))?.sandboxId;
    if (!sandboxId) return null;
    const steers = await ctx.runMutation(state.takePendingSteers, ref);
    if (!steers.length) return null;
    const steerText = steers.join("\n\n");
    if (isSubq) {
      await interruptSubqRun(ctx, sandbox, turn.prompt.promptId);
      const parent = `/home/user/disposabl-workspaces/${turn.threadId}`;
      const cwd = turn.appSlug ? `${parent}/${turn.appSlug}` : parent;
      const codexThreadId = turn.prompt.conversationId !== turn.prompt.promptId ? turn.prompt.conversationId : undefined;
      const runId = `subq_${Date.now()}_${randomBytes(4).toString("hex")}`;
      const prompt = await runSubqPrompt(ctx, sandbox, { runId, cwd, prompt: steerText, codexThreadId, useSkills: turn.useSkills });
      await ctx.runMutation(state.setPrompt, {
        ...ref,
        prompt: { promptId: prompt.promptId, conversationId: prompt.conversationId },
      });
      return null;
    }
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
    const isSubq = turn.model === "subq-savant-1.4";
    const sandbox = sandboxRef(ref.userId, turn.sandboxKey);
    const sandboxId = (await getSandbox(ctx, sandbox))?.sandboxId;
    if (sandboxId && turn.prompt) {
      if (isSubq) await interruptSubqRun(ctx, sandbox, turn.prompt.promptId).catch(() => {});
      else await interrupt(sandboxId, turn.prompt.conversationId).catch(() => {});
    }
    return await finish(ctx, ref, sandboxId ? sandbox : undefined, turn.cancelled ? "Stopped by user." : "The coding agent timed out.");
  },
});
