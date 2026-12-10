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
import type * as ai from "../ai.js";
import type * as apps from "../apps.js";
import type * as auth from "../auth.js";
import type * as bashTool from "../bashTool.js";
import type * as boat from "../boat.js";
import type * as deployments from "../deployments.js";
import type * as files from "../files.js";
import type * as http from "../http.js";
import type * as ping from "../ping.js";
import type * as previews from "../previews.js";
import type * as provisioning_convexProject from "../provisioning/convexProject.js";
import type * as provisioning_githubRepo from "../provisioning/githubRepo.js";
import type * as provisioning_providers from "../provisioning/providers.js";
import type * as provisioning_setup from "../provisioning/setup.js";
import type * as provisioning_starter from "../provisioning/starter.js";
import type * as provisioning_state from "../provisioning/state.js";
import type * as threads_index from "../threads/index.js";
import type * as users from "../users.js";
import type * as workflows from "../workflows.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  agents: typeof agents;
  ai: typeof ai;
  apps: typeof apps;
  auth: typeof auth;
  bashTool: typeof bashTool;
  boat: typeof boat;
  deployments: typeof deployments;
  files: typeof files;
  http: typeof http;
  ping: typeof ping;
  previews: typeof previews;
  "provisioning/convexProject": typeof provisioning_convexProject;
  "provisioning/githubRepo": typeof provisioning_githubRepo;
  "provisioning/providers": typeof provisioning_providers;
  "provisioning/setup": typeof provisioning_setup;
  "provisioning/starter": typeof provisioning_starter;
  "provisioning/state": typeof provisioning_state;
  "threads/index": typeof threads_index;
  users: typeof users;
  workflows: typeof workflows;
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
  staticHosting: import("@convex-dev/static-hosting/_generated/component.js").ComponentApi<"staticHosting">;
  otaHosting: import("@convex-dev/static-hosting/_generated/component.js").ComponentApi<"otaHosting">;
  agent: import("@convex-dev/agent/_generated/component.js").ComponentApi<"agent">;
  auth: import("@convex-dev/auth/_generated/component.js").ComponentApi<"auth">;
  authPassword: import("@convex-dev/auth/components/password/_generated/component.js").ComponentApi<"authPassword">;
  authUsername: import("@convex-dev/auth/components/username/_generated/component.js").ComponentApi<"authUsername">;
  workflow: import("@convex-dev/workflow/_generated/component.js").ComponentApi<"workflow">;
  aiBudget: import("@convex-dev/ai-budget/_generated/component.js").ComponentApi<"aiBudget">;
  boat: import("@boatdev/convex/_generated/component.js").ComponentApi<"boat">;
};
