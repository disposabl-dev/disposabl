import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

crons.daily("prune state machine history", { hourUTC: 4, minuteUTC: 17 }, internal.machines.pruneOldHistory, {});
crons.daily("prune old telemetry events", { hourUTC: 4, minuteUTC: 37 }, internal.telemetry.pruneOldEvents, {});
crons.interval("reconcile active store releases", { minutes: 10 }, internal.publishing.index.reconcileDue, {});
crons.interval("reconcile pending custom domains", { minutes: 10 }, internal.domains.internal.reconcilePending, {});
crons.interval("sweep v2 billing credits", { minutes: 10 }, internal.v2.billing.sweep, {});

export default crons;
