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
import type * as apps_actions_convexProject from "../apps/actions/convexProject.js";
import type * as apps_actions_githubRepo from "../apps/actions/githubRepo.js";
import type * as apps_actions_providers from "../apps/actions/providers.js";
import type * as apps_actions_run from "../apps/actions/run.js";
import type * as apps_actions_starter from "../apps/actions/starter.js";
import type * as apps_actions_state from "../apps/actions/state.js";
import type * as apps_connections from "../apps/connections.js";
import type * as apps_index from "../apps/index.js";
import type * as apps_internal from "../apps/internal.js";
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
  "apps/actions/convexProject": typeof apps_actions_convexProject;
  "apps/actions/githubRepo": typeof apps_actions_githubRepo;
  "apps/actions/providers": typeof apps_actions_providers;
  "apps/actions/run": typeof apps_actions_run;
  "apps/actions/starter": typeof apps_actions_starter;
  "apps/actions/state": typeof apps_actions_state;
  "apps/connections": typeof apps_connections;
  "apps/index": typeof apps_index;
  "apps/internal": typeof apps_internal;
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
  macosHosting: import("@convex-dev/static-hosting/_generated/component.js").ComponentApi<"macosHosting">;
  otaHosting: import("@convex-dev/static-hosting/_generated/component.js").ComponentApi<"otaHosting">;
  files: import("@disposabl/kit/server/files/_generated/component.js").ComponentApi<"files">;
};
