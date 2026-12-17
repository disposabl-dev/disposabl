import { defineMachines, type Machines } from "@convex-dev/state-machines";
import { createDesktopRequestMachine } from "@disposabl/kit/server/auth/desktop";
import { components, internal } from "./_generated/api";
import { agentThread } from "./agent/machine";
import { connectionFlow } from "./connections/machine";
import { deployment } from "./deployments/machine";
import { preview } from "./previews/machine";
import schema from "./schema";

export const desktopRequest = createDesktopRequestMachine();
export { agentThread, connectionFlow, deployment, preview };

export const machines: Machines<typeof schema> = defineMachines(
  schema,
  [desktopRequest, connectionFlow, agentThread, preview, deployment],
  {
    component: components.stateMachines,
    functions: internal.machines,
  },
);

export const {
  deliverEvent,
  findDueTimers,
  deliverDueTimers,
  listFailingTimers,
  retryFailingTimers,
  wakeTimerLoop,
  pruneHistory,
} = machines.defineFunctions();
