import { createHttpRouter } from "@disposabl/kit/server/lib/http";
import { components } from "./_generated/api";
import { callback } from "./connections/callback";
import { callbackPath } from "./lib/oauth";
import { registerRoutes } from "./platformKeys";

export default createHttpRouter(components.staticHosting, (http) => {
  registerRoutes(http);
  for (const provider of ["github", "convex"] as const) {
    http.route({ path: callbackPath(provider), method: "GET", handler: callback(provider) });
  }
});
