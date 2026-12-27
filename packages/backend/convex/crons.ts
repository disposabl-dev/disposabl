import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

crons.daily("prune state machine history", { hourUTC: 4, minuteUTC: 17 }, internal.machines.pruneOldHistory, {});
crons.interval("refresh boat sandbox template", { hours: 6 }, internal.agent.sandbox.refreshBoatTemplate, {});
crons.interval("refresh cubicle sandbox template", { hours: 6 }, internal.agent.sandbox.refreshCubicleTemplate, {});

crons.hourly("prune push receipts", { minuteUTC: 25 }, internal.notifications.relay.prune, {});

export default crons;
