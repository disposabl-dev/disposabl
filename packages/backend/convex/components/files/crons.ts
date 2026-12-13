import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();
crons.interval(
  "Expire uploads and retry deletions",
  { minutes: 15 },
  internal.cleanup.sweep,
);
crons.daily(
  "Remove unclaimed uploads",
  { hourUTC: 3 },
  internal.cleanup.sweepBlobs,
  {},
);
export default crons;
