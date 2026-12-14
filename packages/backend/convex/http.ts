import { createHttpRouter } from "@disposabl/kit/server/lib/http";
import { components } from "./_generated/api";
import { registerRoutes } from "./platformKeys";

export default createHttpRouter(components.staticHosting, registerRoutes, ["/connections/github"]);
