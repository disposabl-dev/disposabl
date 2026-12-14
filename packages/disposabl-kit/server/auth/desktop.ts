import { internalMutationGeneric, mutationGeneric, queryGeneric, type ApiFromModules } from "convex/server";
import { ConvexError, v } from "convex/values";
import { authenticationEnabled } from "../../features";
import { requireUserId } from "../lib/auth";

const lifetime = 5 * 60_000;
const id = v.id("desktopRequests");

async function hash(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

export const expireDesktop = internalMutationGeneric({
  args: { id },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    if (await ctx.db.get("desktopRequests", id)) await ctx.db.delete("desktopRequests", id);
  },
});

type Expire = ApiFromModules<{ auth: { expireDesktop: typeof expireDesktop } }>["auth"]["expireDesktop"];

export function desktopAuth(expire: Expire, enabled = authenticationEnabled) {
  const startDesktop = mutationGeneric({
    args: { publicKey: v.bytes() },
    returns: v.object({ id, proof: v.string(), code: v.string(), expiresAt: v.number() }),
    handler: async (ctx, { publicKey }) => {
      if (!enabled || publicKey.byteLength !== 294) throw new ConvexError("Invalid desktop request");
      const proof = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
      const code = Array.from(crypto.getRandomValues(new Uint8Array(4)), (n) => n.toString(16).padStart(2, "0"))
        .join("")
        .toUpperCase();
      const expiresAt = Date.now() + lifetime;
      const id = await ctx.db.insert("desktopRequests", {
        publicKey,
        proofHash: await hash(proof),
        codeHash: await hash(code),
        attempts: 0,
        expiresAt,
      });
      await ctx.scheduler.runAt(expiresAt, expire, { id });
      return { id, proof, code, expiresAt };
    },
  });

  // A link identifies the request only. Neither the code, the proof nor the
  // encrypted credential is exposed to a subscriber with the URL.
  const desktopStatus = queryGeneric({
    args: { request: v.string() },
    returns: v.union(v.null(), v.object({ id, publicKey: v.bytes(), approved: v.boolean() })),
    handler: async (ctx, { request }) => {
      const id = enabled ? ctx.db.normalizeId("desktopRequests", request) : null;
      const row = id && (await ctx.db.get("desktopRequests", id));
      if (!row || row.expiresAt <= Date.now()) return null;
      return { id, publicKey: row.publicKey, approved: !!row.approval };
    },
  });

  const approveDesktop = mutationGeneric({
    args: { id, code: v.string(), sealed: v.bytes() },
    returns: v.union(v.literal("approved"), v.literal("incorrect"), v.literal("expired")),
    handler: async (ctx, { id, code, sealed }) => {
      const userId = await requireUserId(ctx);
      const row = await ctx.db.get("desktopRequests", id);
      if (!enabled || !row || row.approval || row.expiresAt <= Date.now()) return "expired" as const;
      const normalized = code.replace(/[\s-]/g, "").toUpperCase();
      if (sealed.byteLength !== 256 || normalized.length !== 8 || (await hash(normalized)) !== row.codeHash) {
        if (row.attempts >= 4) {
          await ctx.db.delete("desktopRequests", id);
          return "expired" as const;
        }
        await ctx.db.patch("desktopRequests", id, { attempts: row.attempts + 1 });
        return "incorrect" as const;
      }
      await ctx.db.patch("desktopRequests", id, { approval: { userId, sealed } });
      return "approved" as const;
    },
  });

  const takeDesktop = mutationGeneric({
    args: { id, proof: v.string(), cancel: v.boolean() },
    returns: v.union(v.null(), v.object({ sealed: v.bytes(), userId: v.id("users") })),
    handler: async (ctx, { id, proof, cancel }) => {
      const row = await ctx.db.get("desktopRequests", id);
      if (
        !enabled ||
        !row ||
        row.expiresAt <= Date.now() ||
        proof.length !== 44 ||
        (await hash(proof)) !== row.proofHash ||
        (!cancel && !row.approval)
      )
        return null;
      await ctx.db.delete("desktopRequests", id);
      return cancel ? null : row.approval;
    },
  });
  return { startDesktop, desktopStatus, approveDesktop, takeDesktop };
}
