"use node";

import { ConvexError, v } from "convex/values";
import { components, internal } from "../_generated/api";
import { env, internalAction } from "../_generated/server";
import { boat, ensureSandbox, READY_STATES, SANDBOX_SNAPSHOT, userRef } from "../agent/sandbox";

const DEFAULT_TTL_SECONDS = 1800;

export const startSession = internalAction({
  args: { userId: v.id("users"), ttlSeconds: v.optional(v.number()) },
  returns: v.object({
    canvasUrl: v.string(),
    sandboxId: v.string(),
    snapshot: v.string(),
    ttlSeconds: v.number(),
  }),
  handler: async (ctx, { userId, ttlSeconds: rawTtl }) => {
    const ttlSeconds = Math.max(300, Math.min(7200, Math.floor(rawTtl ?? DEFAULT_TTL_SECONDS)));
    const ref = userRef(userId);
    const log = (event: string, durationMs: number, data?: Record<string, unknown>) => {
      void ctx.runMutation(internal.telemetry.logEvent, { category: "devices", event, userId, durationMs, data }).catch(() => {});
    };

    const sandbox = await ensureSandbox(ctx, userId, "devices", ref, true, async () => false, log);
    if (!sandbox.ready) throw new ConvexError("Failed to start Boat sandbox for devices.");
    if (sandbox.peachReady) await sandbox.peachReady;

    const row = await ctx.runQuery(components.boat.sandboxes.get, ref);
    if (!row?.sandboxId) throw new ConvexError("Boat sandbox is missing after boot.");

    // Ensure the isolated Peach bridge + 10-device Canvas are listening on :7670 (covers warm sandboxes too)
    const peachKey = env.PEACH_API_KEY?.trim();
    const keyB64 = peachKey ? Buffer.from(peachKey, "utf8").toString("base64") : "";
    const checkCmd = [
      `if ! curl -sf http://127.0.0.1:7670/health >/dev/null 2>&1; then`,
      keyB64
        ? `  if [ -x /usr/local/sbin/peach-bridge-bootstrap ]; then printf '%s' '${keyB64}' | base64 -d | sudo /usr/local/sbin/peach-bridge-bootstrap; fi;`
        : `  sudo systemctl start --no-block peach-canvas.service >/dev/null 2>&1 || true;`,
      `  for _ in $(seq 1 40); do curl -sf http://127.0.0.1:7670/health >/dev/null 2>&1 && break; sleep 0.5; done;`,
      `fi`,
      `curl -sf http://127.0.0.1:7670/health >/dev/null 2>&1`,
    ].join("\n");
    const check = await boat.exec(ctx, { ...ref, command: checkCmd, timeoutSeconds: 30 });
    if (check.exitCode !== 0) {
      throw new ConvexError("Peach Canvas (:7670) did not become ready inside the Boat sandbox. Verify PEACH_API_KEY is configured.");
    }

    await boat.update(ctx, { ...ref, ttlSeconds }).catch(() => {});
    const hosted = await boat.host(ctx, { ...ref, port: 7670, public: false, title: "Disposabl 10-Device Canvas" });

    return {
      canvasUrl: hosted.url,
      sandboxId: row.sandboxId,
      snapshot: SANDBOX_SNAPSHOT,
      ttlSeconds,
    };
  },
});

export const heartbeatSession = internalAction({
  args: { userId: v.id("users"), ttlSeconds: v.optional(v.number()) },
  returns: v.object({ ok: v.boolean(), ttlSeconds: v.number() }),
  handler: async (ctx, { userId, ttlSeconds: rawTtl }) => {
    const ttlSeconds = Math.max(300, Math.min(7200, Math.floor(rawTtl ?? DEFAULT_TTL_SECONDS)));
    const ref = userRef(userId);
    const row = await ctx.runQuery(components.boat.sandboxes.get, ref);
    if (!row?.sandboxId) return { ok: false, ttlSeconds };
    await boat.update(ctx, { ...ref, ttlSeconds }).catch(() => {});
    return { ok: true, ttlSeconds };
  },
});

export type StopSessionResult = {
  ok: boolean;
  stopped: boolean;
  reason?: string;
  activeTunnels?: number[];
  activeAgent?: boolean;
};

export const stopSession = internalAction({
  args: { userId: v.id("users"), force: v.optional(v.boolean()) },
  returns: v.object({
    ok: v.boolean(),
    stopped: v.boolean(),
    reason: v.optional(v.string()),
    activeTunnels: v.optional(v.array(v.number())),
    activeAgent: v.optional(v.boolean()),
  }),
  handler: async (ctx, { userId, force }): Promise<StopSessionResult> => {
    const ref = userRef(userId);
    const row = await ctx.runQuery(components.boat.sandboxes.get, ref);
    if (!row?.sandboxId || row.state === "archived") {
      return { ok: true, stopped: false, reason: "already_stopped" };
    }

    if (!force) {
      const thread: { state: { kind: string } } | null = await ctx.runQuery(
        internal.agent.internal.getThreadState,
        { userId },
      );
      const activeAgent = Boolean(thread && thread.state.kind !== "idle");

      let activeTunnels: number[] = [];
      if (READY_STATES.has(row.state)) {
        const probe = await boat
          .exec(ctx, {
            ...ref,
            command: "curl -sf --max-time 3 http://127.0.0.1:7670/health 2>/dev/null || true",
            timeoutSeconds: 10,
          })
          .catch(() => null);
        if (probe?.exitCode === 0 && probe.stdout.trim()) {
          try {
            const parsed = JSON.parse(probe.stdout) as { tunnels?: unknown };
            if (Array.isArray(parsed.tunnels)) {
              activeTunnels = parsed.tunnels.filter(
                (port): port is number => typeof port === "number" && Number.isInteger(port),
              );
            }
          } catch {
            // ignore malformed health output
          }
        }
      }

      if (activeTunnels.length > 0 || activeAgent) {
        const tunnelSummary =
          activeTunnels.length === 1
            ? `active tunnel on port ${activeTunnels[0]}`
            : activeTunnels.length > 1
              ? `active tunnels on ports ${activeTunnels.join(", ")}`
              : "";
        const reason =
          tunnelSummary && activeAgent
            ? `Refusing to stop shared Boat sandbox: ${tunnelSummary} and a Disposabl cloud agent run are still active. Disconnect one app with \`disposabl devices stop --port <port>\` or pass \`--force\` to stop it anyway.`
            : tunnelSummary
              ? `Refusing to stop shared Boat sandbox: ${tunnelSummary} ${activeTunnels.length === 1 ? "is" : "are"} still connected. Disconnect one app with \`disposabl devices stop --port ${activeTunnels.length === 1 ? activeTunnels[0] : "<port>"}\` or pass \`--force\` to stop the sandbox for all apps.`
              : "Refusing to stop shared Boat sandbox: a Disposabl cloud agent run is currently using it. Pass `--force` to stop it anyway.";
        return {
          ok: false,
          stopped: false,
          reason,
          activeTunnels,
          activeAgent,
        };
      }
    }

    await boat.stop(ctx, ref);
    return { ok: true, stopped: true };
  },
});
