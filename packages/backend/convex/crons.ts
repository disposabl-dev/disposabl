import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

crons.daily(
  "prune state machine history",
  { hourUTC: 4, minuteUTC: 17 },
  internal.machines.pruneOldHistory,
  {},
);
crons.daily(
  "prune agent state machine history",
  { hourUTC: 4, minuteUTC: 23 },
  internal.machines.pruneOldAgentHistory,
  {},
);
crons.daily(
  "prune old usage events",
  { hourUTC: 4, minuteUTC: 31 },
  internal.usage.pruneOldEvents,
  {},
);
crons.daily(
  "prune old native build artifacts",
  { hourUTC: 5, minuteUTC: 17 },
  internal.deployments.retention.pruneAll,
  {},
);
crons.interval(
  "refresh boat sandbox template",
  { hours: 6 },
  internal.agent.sandbox.refreshBoatTemplate,
  {},
);
crons.interval(
  "refresh cubicle sandbox template",
  { hours: 6 },
  internal.agent.sandbox.refreshCubicleTemplate,
  {},
);

crons.hourly("prune push receipts", { minuteUTC: 25 }, internal.notifications.relay.prune, {});
crons.hourly("prune feedback receipts", { minuteUTC: 35 }, internal.feedbackRelay.prune, {});

export default crons;
