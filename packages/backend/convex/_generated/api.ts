/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as agents from "../agents.js";
import type * as agents_internal from "../agents/internal.js";
import type * as ai from "../ai.js";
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
import type * as bashTool from "../bashTool.js";
import type * as boat from "../boat.js";
import type * as connections_internal from "../connections/internal.js";
import type * as connections_verify from "../connections/verify.js";
import type * as deployments from "../deployments.js";
import type * as deployments_index from "../deployments/index.js";
import type * as deployments_internal from "../deployments/internal.js";
import type * as files from "../files.js";
import type * as http from "../http.js";
import type * as pagination from "../pagination.js";
import type * as ping from "../ping.js";
import type * as platformKeys from "../platformKeys.js";
import type * as previews from "../previews.js";
import type * as previews_index from "../previews/index.js";
import type * as previews_internal from "../previews/internal.js";
import type * as threads_index from "../threads/index.js";
import type * as users from "../users.js";
import type * as workflows from "../workflows.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";
import { anyApi, componentsGeneric } from "convex/server";

const fullApi: ApiFromModules<{
  agents: typeof agents;
  "agents/internal": typeof agents_internal;
  ai: typeof ai;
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
  bashTool: typeof bashTool;
  boat: typeof boat;
  "connections/internal": typeof connections_internal;
  "connections/verify": typeof connections_verify;
  deployments: typeof deployments;
  "deployments/index": typeof deployments_index;
  "deployments/internal": typeof deployments_internal;
  files: typeof files;
  http: typeof http;
  pagination: typeof pagination;
  ping: typeof ping;
  platformKeys: typeof platformKeys;
  previews: typeof previews;
  "previews/index": typeof previews_index;
  "previews/internal": typeof previews_internal;
  "threads/index": typeof threads_index;
  users: typeof users;
  workflows: typeof workflows;
}> = anyApi as any;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
> = anyApi as any;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
> = anyApi as any;

export const components = componentsGeneric() as unknown as {
  staticHosting: import("@convex-dev/static-hosting/_generated/component.js").ComponentApi<"staticHosting">;
  otaHosting: import("@convex-dev/static-hosting/_generated/component.js").ComponentApi<"otaHosting">;
  agent: import("@convex-dev/agent/_generated/component.js").ComponentApi<"agent">;
  auth: import("@convex-dev/auth/_generated/component.js").ComponentApi<"auth">;
  mcp: import("@convex-dev/mcp/_generated/component.js").ComponentApi<"mcp">;
  r2: import("@convex-dev/r2/_generated/component.js").ComponentApi<"r2">;
  authPassword: import("@convex-dev/auth/components/password/_generated/component.js").ComponentApi<"authPassword">;
  authUsername: import("@convex-dev/auth/components/username/_generated/component.js").ComponentApi<"authUsername">;
  workflow: import("@convex-dev/workflow/_generated/component.js").ComponentApi<"workflow">;
  aiBudget: import("@convex-dev/ai-budget/_generated/component.js").ComponentApi<"aiBudget">;
  boat: import("@boatdev/convex/_generated/component.js").ComponentApi<"boat">;
};
