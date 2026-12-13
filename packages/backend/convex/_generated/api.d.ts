/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as apps from "../apps.js";
import type * as apps_convexProject from "../apps/convexProject.js";
import type * as apps_github from "../apps/github.js";
import type * as apps_internal from "../apps/internal.js";
import type * as apps_providers from "../apps/providers.js";
import type * as apps_provision from "../apps/provision.js";
import type * as apps_starter from "../apps/starter.js";
import type * as apps_state from "../apps/state.js";
import type * as auth from "../auth.js";
import type * as connections from "../connections.js";
import type * as connections_flows from "../connections/flows.js";
import type * as files from "../files.js";
import type * as http from "../http.js";
import type * as platformKeys from "../platformKeys.js";
import type * as users from "../users.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  apps: typeof apps;
  "apps/convexProject": typeof apps_convexProject;
  "apps/github": typeof apps_github;
  "apps/internal": typeof apps_internal;
  "apps/providers": typeof apps_providers;
  "apps/provision": typeof apps_provision;
  "apps/starter": typeof apps_starter;
  "apps/state": typeof apps_state;
  auth: typeof auth;
  connections: typeof connections;
  "connections/flows": typeof connections_flows;
  files: typeof files;
  http: typeof http;
  platformKeys: typeof platformKeys;
  users: typeof users;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  auth: import("@convex-dev/auth/_generated/component.js").ComponentApi<"auth">;
  authPassword: import("@convex-dev/auth/components/password/_generated/component.js").ComponentApi<"authPassword">;
  authUsername: import("@convex-dev/auth/components/username/_generated/component.js").ComponentApi<"authUsername">;
  authGoogle: import("@convex-dev/auth/components/google/_generated/component.js").ComponentApi<"authGoogle">;
  authApple: import("@convex-dev/auth/components/apple/_generated/component.js").ComponentApi<"authApple">;
  mcp: import("@convex-dev/mcp/_generated/component.js").ComponentApi<"mcp">;
  staticHosting: import("@convex-dev/static-hosting/_generated/component.js").ComponentApi<"staticHosting">;
  otaHosting: import("@convex-dev/static-hosting/_generated/component.js").ComponentApi<"otaHosting">;
  files: import("@disposabl/kit/server/files/_generated/component.js").ComponentApi<"files">;
};
