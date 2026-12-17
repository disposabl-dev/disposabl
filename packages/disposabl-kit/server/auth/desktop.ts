import { defineMachine } from "@convex-dev/state-machines";
import {
  defineSchema,
  type GenericQueryCtx,
  type QueryBuilder,
  type RegisteredMutation,
} from "convex/server";
import {
  ConvexError,
  v,
  type GenericValidator,
  type Infer,
  type ObjectType,
  type PropertyValidators,
} from "convex/values";
import { authenticationEnabled } from "../../features";
import { requireUserId } from "../lib/auth";
import { authTables } from "./schema";

export const DESKTOP_REQUEST_LIFETIME_MS = 5 * 60_000;
const id = v.id("desktopRequests");
const authSchema = defineSchema(authTables);

async function hash(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

export function createDesktopRequestMachine(enabled = authenticationEnabled) {
  return defineMachine(
    authSchema,
    {
      name: "desktopRequest",
      table: "desktopRequests",
      description:
        "A desktop or CLI sign-in request, from key exchange through browser approval and one-time session collection.",
      callers: {
        client: "Desktop sign-in is unavailable.",
        user: "Sign in to approve a desktop sign-in request.",
      },
      events: {
        client: {
          START: {},
          COLLECT: {},
          CANCEL: {},
        },
        user: {
          APPROVE: { userId: v.id("users"), sealed: v.bytes() },
          FAIL_ATTEMPT: {},
        },
      },
      guards: {
        notExpired: "This desktop sign-in request has expired.",
        attemptsRemain: "Too many incorrect approval codes.",
      },
      states: {
        start: {
          on: {
            START: {
              to: "pending",
              effect: "start",
              description: "A desktop or CLI client opens a new sign-in request with a temporary public key.",
            },
          },
        },
        pending: {
          description: "Waiting for a signed-in browser to verify the 8-character code and seal a session.",
          timers: {
            EXPIRE: {
              at: "expiresAt",
              after: DESKTOP_REQUEST_LIFETIME_MS,
              description: "Expires an unapproved desktop sign-in request after 5 minutes.",
            },
          },
          on: {
            APPROVE: {
              to: "approved",
              guard: "notExpired",
              effect: "approve",
              description: "The signed-in browser verifies the code and seals a fresh session for the desktop client.",
            },
            FAIL_ATTEMPT: [
              {
                guard: ["notExpired", "attemptsRemain"],
                effect: "recordFailedAttempt",
                description: "Counts an incorrect code attempt while keeping the original expiration deadline.",
              },
              {
                to: "locked",
                guard: "notExpired",
                description: "Locks the request after five incorrect approval code attempts.",
              },
            ],
            CANCEL: {
              to: "cancelled",
              guard: "notExpired",
              description: "The requesting desktop client cancels the pending sign-in request.",
            },
            EXPIRE: {
              to: "expired",
              description: "Marks the pending request expired once its 5-minute window elapses.",
            },
          },
        },
        approved: {
          description: "Approved in the browser with an encrypted session waiting for one-time desktop collection.",
          timers: {
            EXPIRE: {
              at: "expiresAt",
              description: "Expires an uncollected approved session once the original 5-minute window elapses.",
            },
          },
          on: {
            COLLECT: {
              to: "collected",
              guard: "notExpired",
              description: "The desktop client proves possession of its secret and collects the encrypted session once.",
            },
            CANCEL: {
              to: "cancelled",
              guard: "notExpired",
              description: "The desktop client discards the approved session without collecting it.",
            },
            EXPIRE: {
              to: "expired",
              description: "Erases an approved session that was never collected before the deadline.",
            },
          },
        },
        collected: {
          description: "The desktop client collected the encrypted session and the secret was cleared.",
        },
        cancelled: {
          description: "The desktop client cancelled the sign-in request before completion.",
        },
        locked: {
          description: "Locked after five incorrect approval code attempts.",
        },
        expired: {
          description: "Expired after the 5-minute sign-in window elapsed.",
        },
      },
    },
    {
      callers: {
        client: () => enabled,
        user: async (ctx) => enabled && Boolean(await ctx.auth.getUserIdentity()),
      },
      guards: {
        notExpired: (_ctx, { state }) => state.expiresAt > Date.now(),
        attemptsRemain: (_ctx, { state }) => state.attempts < 4,
      },
      effects: {
        start: async () => ({ kind: "pending", attempts: 0 }),
        approve: async (_ctx, { state, event }) => ({
          kind: "approved",
          userId: event.userId,
          sealed: event.sealed,
          expiresAt: state.expiresAt,
        }),
        recordFailedAttempt: async (_ctx, { state }) => ({
          ...state,
          attempts: state.attempts + 1,
        }),
      },
    },
  );
}

export type DesktopRequestMachine = ReturnType<typeof createDesktopRequestMachine>;

type GuardedMutationBuilder = <
  Args extends PropertyValidators,
  Returns extends GenericValidator,
>(definition: {
  args: Args;
  returns: Returns;
  handler: (ctx: any, args: ObjectType<Args>) => Promise<Infer<Returns>> | Infer<Returns>;
}) => RegisteredMutation<"public", ObjectType<Args>, Promise<Infer<Returns>>>;

export function desktopAuth(
  machine: DesktopRequestMachine,
  builders: {
    mutation: GuardedMutationBuilder;
    query: QueryBuilder<any, "public">;
  },
  enabled = authenticationEnabled,
) {
  const { mutation, query } = builders;

  const startDesktop = mutation({
    args: { publicKey: v.bytes() },
    returns: v.object({ id, proof: v.string(), code: v.string(), expiresAt: v.number() }),
    handler: async (ctx, { publicKey }) => {
      if (!enabled || publicKey.byteLength !== 294) throw new ConvexError("Invalid desktop request");
      const proof = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
      const code = Array.from(crypto.getRandomValues(new Uint8Array(4)), (n) => n.toString(16).padStart(2, "0"))
        .join("")
        .toUpperCase();
      const created = await machine.create(
        ctx,
        {
          publicKey,
          proofHash: await hash(proof),
          codeHash: await hash(code),
        },
        { type: "START" },
      );
      const row = await ctx.db.get("desktopRequests", created.id);
      if (!row || row.state.kind !== "pending") throw new ConvexError("Invalid desktop request");
      return { id: created.id, proof, code, expiresAt: row.state.expiresAt };
    },
  });

  // A link identifies the request only. Neither the code, the proof nor the
  // encrypted credential is exposed to a subscriber with the URL.
  const desktopStatus = query({
    args: { request: v.string() },
    returns: v.union(v.null(), v.object({ id, publicKey: v.bytes(), approved: v.boolean() })),
    handler: async (ctx: GenericQueryCtx<any>, { request }: { request: string }) => {
      const requestId = enabled ? ctx.db.normalizeId("desktopRequests", request) : null;
      const row = requestId && (await ctx.db.get("desktopRequests", requestId));
      if (!row || (row.state.kind !== "pending" && row.state.kind !== "approved")) return null;
      return { id: requestId, publicKey: row.publicKey, approved: row.state.kind === "approved" };
    },
  });

  const approveDesktop = mutation({
    args: { id, code: v.string(), sealed: v.bytes() },
    returns: v.union(v.literal("approved"), v.literal("incorrect"), v.literal("expired")),
    handler: async (ctx, { id: requestId, code, sealed }) => {
      const userId = await requireUserId(ctx);
      const row = await ctx.db.get("desktopRequests", requestId);
      if (!enabled || !row || row.state.kind !== "pending" || row.state.expiresAt <= Date.now()) {
        return "expired" as const;
      }
      const normalized = code.replace(/[\s-]/g, "").toUpperCase();
      if (sealed.byteLength !== 256 || normalized.length !== 8 || (await hash(normalized)) !== row.codeHash) {
        const res = await machine.trySend(ctx, requestId, { type: "FAIL_ATTEMPT" });
        if (res.status !== "done" || res.to === "locked") return "expired" as const;
        return "incorrect" as const;
      }
      const res = await machine.trySend(ctx, requestId, { type: "APPROVE", userId, sealed });
      return res.status === "done" ? ("approved" as const) : ("expired" as const);
    },
  });

  const takeDesktop = mutation({
    args: { id, proof: v.string(), cancel: v.boolean() },
    returns: v.union(v.null(), v.object({ sealed: v.bytes(), userId: v.id("users") })),
    handler: async (ctx, { id: requestId, proof, cancel }) => {
      const row = await ctx.db.get("desktopRequests", requestId);
      if (!enabled || !row || (row.state.kind !== "pending" && row.state.kind !== "approved")) return null;
      if (row.state.expiresAt <= Date.now() || proof.length !== 44 || (await hash(proof)) !== row.proofHash) {
        return null;
      }
      if (cancel) {
        await machine.trySend(ctx, requestId, { type: "CANCEL" });
        return null;
      }
      if (row.state.kind !== "approved") return null;
      const approval = { sealed: row.state.sealed, userId: row.state.userId };
      const res = await machine.trySend(ctx, requestId, { type: "COLLECT" });
      return res.status === "done" ? approval : null;
    },
  });

  return { startDesktop, desktopStatus, approveDesktop, takeDesktop };
}
