import { FxFencedError, type Persistence } from "libfx";
import { components } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";

const INLINE_MAX = 32 * 1024;
const toBuf = (bytes: Uint8Array) =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

export function createAgentV2Persistence(
  ctx: ActionCtx,
  userId: string,
  threadId: string,
): Persistence {
  return {
    async load() {
      const state = await ctx.runQuery(components.agentV2.persistence.load, { threadId });
      const readBlob = async (id: string) =>
        (await ctx.storage.get(id as Id<"_storage">))?.arrayBuffer().then((b) => new Uint8Array(b));
      const [cpData, journal] = await Promise.all([
        state.checkpointStorageId && state.checkpointThrough
          ? readBlob(state.checkpointStorageId)
          : Promise.resolve(undefined),
        Promise.all(
          state.records.map(async (r) => {
            const bytes = r.data
              ? new Uint8Array(r.data)
              : r.storageId
                ? await readBlob(r.storageId)
                : undefined;
            return bytes ? { cursor: r.cursor, data: bytes } : null;
          }),
        ),
      ]);
      const valid = journal.filter(
        (x): x is { cursor: string; data: Uint8Array<ArrayBuffer> } => x !== null,
      );
      return {
        ...(cpData &&
          state.checkpointThrough && {
            checkpoint: { through: state.checkpointThrough, data: cpData },
          }),
        ...(valid.length && { journal: valid }),
        head: state.headCursor,
      };
    },
    async append({ expected, idempotencyKey, data }) {
      const buf = toBuf(data);
      const big = buf.byteLength > INLINE_MAX;
      const storageId = big
        ? await ctx.storage.store(new Blob([buf], { type: "application/octet-stream" }))
        : undefined;
      const res = await ctx.runMutation(components.agentV2.persistence.append, {
        userId,
        threadId,
        expected,
        idempotencyKey,
        ...(big ? { storageId } : { data: buf }),
      });
      if (res.orphanStorageId) {
        await ctx.storage.delete(res.orphanStorageId as Id<"_storage">).catch(() => {});
      }
      if (!res.ok) throw new FxFencedError(`AgentV2 session ${threadId} was fenced by a newer worker`);
      return { cursor: res.cursor };
    },
    async saveCheckpoint({ through, data }) {
      const storageId = await ctx.storage.store(
        new Blob([toBuf(data)], { type: "application/octet-stream" }),
      );
      const { deletedStorageIds } = await ctx.runMutation(
        components.agentV2.persistence.saveCheckpoint,
        {
          userId,
          threadId,
          through,
          storageId,
        },
      );
      await Promise.all(
        deletedStorageIds.map((id) =>
          ctx.storage.delete(id as Id<"_storage">).catch(() => {}),
        ),
      );
    },
  };
}
