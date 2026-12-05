import { createHttp } from "@disposabl-kit/server/http.ts";
import { authorizeSandbox, registerSandboxRoutes } from "./agent/http";
import { publish } from "./apps/http";
import { publishPath } from "./apps/validators";
import { registerProviderConnections } from "./connections/http";
import { reportDeployment } from "./deployments/http";
import { appleProduction } from "./deployments/appleHttp";
import { convexRelay } from "./deployments/relayHttp";
import { registerFrontendRoutes } from "./frontendRoutes";

const http = createHttp(undefined, authorizeSandbox);
registerSandboxRoutes(http);
registerProviderConnections(http);
registerFrontendRoutes(http);
http.route({ path: "/github/deployments", method: "POST", handler: reportDeployment });
http.route({ path: "/github/convex", method: "POST", handler: convexRelay });
http.route({ path: "/github/apple-production", method: "POST", handler: appleProduction });
http.route({ path: publishPath, method: "POST", handler: publish });
export default http;
