import type { HttpRouter } from "convex/server";
import { platform } from "@disposabl-kit/server/platforms.ts";
import { httpAction } from "./_generated/server";

const removed = httpAction(async () => new Response("Not Found", { status: 404 }));

export function registerFrontendRoutes(http: HttpRouter) {
  if (platform.credentials) http.route({ path: "/dashboard/api-keys", method: "GET", handler: removed });
  for (const path of [
    "/connections", "/guides", "/local", "/new", "/preview", "/settings",
  ]) {
    http.route({ path, method: "GET", handler: removed });
  }
  for (const pathPrefix of ["/apps/", "/build/", "/guides/", "/preview/", "/settings/"]) {
    http.route({ pathPrefix, method: "GET", handler: removed });
  }
  for (const [path, location] of [
    ["/legal/delete-account", "/legal/privacy"],
    ["/legal/privacy-request", "/legal/privacy"],
    ["/privacy-policy", "/legal/privacy"],
    ["/support", "/legal/privacy"],
    ["/terms", "/legal/terms"],
  ]) {
    http.route({
      path,
      method: "GET",
      handler: httpAction(async () => new Response(null, { status: 308, headers: { Location: location } })),
    });
  }
}
