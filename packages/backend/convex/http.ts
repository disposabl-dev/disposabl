import { createHttpRouter } from "@disposabl/kit/server/lib/http";
import { components } from "./_generated/api";
import { callback } from "./connections/callback";
import { relayFeedback } from "./deployments/feedback";
import { workflowEvent } from "./deployments/github";
import { callbackPath } from "./lib/oauth";
import { registerRoutes } from "./platformKeys";

export default createHttpRouter(components.staticHosting, (http) => {
  registerRoutes(http);
  http.route({ path: "/webhooks/github", method: "POST", handler: workflowEvent });
  http.route({ path: "/github/feedback", method: "POST", handler: relayFeedback });
  for (const provider of ["github", "convex"] as const) {
    http.route({ path: callbackPath(provider), method: "GET", handler: callback(provider) });
  }
});
