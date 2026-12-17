import { viewerArgs } from "@convex-dev/state-machines";
import { internalQuery } from "./functions";
import { machines } from "./machines";

// Internal-only operator viewer (Convex Dashboard / `bunx convex run viewer:getOverview '{}'`).
// Never expose `viewer.defineFunctions()` publicly without a real admin authorization check,
// because `listRows`/`findRow` read every machine table and referenced table without per-user filtering.
const viewer = machines.defineViewer({ read: () => true });

export const getOverview = internalQuery({
  args: viewerArgs.getOverview,
  handler: (ctx) => viewer.getOverview(ctx),
});

export const countRowsByState = internalQuery({
  args: viewerArgs.countRowsByState,
  handler: (ctx, args) => viewer.countRowsByState(ctx, args),
});

export const listRows = internalQuery({
  args: viewerArgs.listRows,
  handler: (ctx, args) => viewer.listRows(ctx, args),
});

export const findRow = internalQuery({
  args: viewerArgs.findRow,
  handler: (ctx, args) => viewer.findRow(ctx, args),
});
