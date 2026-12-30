import { HOUR, MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { components } from "../_generated/api";

export const storeRateLimiter = new RateLimiter(components.rateLimiter, {
  syncStore: {
    kind: "token bucket",
    rate: 20,
    period: HOUR,
    capacity: 4,
  },
  submitDraft: {
    kind: "token bucket",
    rate: 12,
    period: HOUR,
    capacity: 3,
  },
  autoApprovePush: {
    kind: "token bucket",
    rate: 1,
    period: 5 * MINUTE,
    capacity: 2,
  },
});
