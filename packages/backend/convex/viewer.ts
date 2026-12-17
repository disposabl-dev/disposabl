import { machines } from "./machines";

const viewer = machines.defineViewer({
  read: async (ctx) => Boolean(await ctx.auth.getUserIdentity()),
});

export const { getOverview, countRowsByState, listRows, findRow } = viewer.defineFunctions();
