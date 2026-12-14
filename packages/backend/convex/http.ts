import { createHttpRouter } from "@disposabl/kit/server/lib/http";
import { components } from "./_generated/api";
import { callback } from "./connections/github";
import { githubCallbackPath } from "./lib/github";
import { registerRoutes } from "./platformKeys";

export default createHttpRouter(components.staticHosting, (http) => {
  registerRoutes(http);
  http.route({ path: githubCallbackPath, method: "GET", handler: callback });
});
