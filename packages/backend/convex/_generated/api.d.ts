/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as agent_actions_boat from "../agent/actions/boat.js";
import type * as agent_actions_credentials from "../agent/actions/credentials.js";
import type * as agent_actions_devices from "../agent/actions/devices.js";
import type * as agent_actions_pairedDeviceClient from "../agent/actions/pairedDeviceClient.js";
import type * as agent_actions_run from "../agent/actions/run.js";
import type * as agent_actions_skillsV5 from "../agent/actions/skillsV5.js";
import type * as agent_actions_subq from "../agent/actions/subq.js";
import type * as agent_actions_workspace from "../agent/actions/workspace.js";
import type * as agent_http from "../agent/http.js";
import type * as agent_index from "../agent/index.js";
import type * as agent_internal from "../agent/internal.js";
import type * as agent_validators from "../agent/validators.js";
import type * as agent_workspaces from "../agent/workspaces.js";
import type * as app from "../app.js";
import type * as apps_actions_convex from "../apps/actions/convex.js";
import type * as apps_actions_create from "../apps/actions/create.js";
import type * as apps_actions_github from "../apps/actions/github.js";
import type * as apps_actions_provider from "../apps/actions/provider.js";
import type * as apps_actions_remove from "../apps/actions/remove.js";
import type * as apps_actions_signing from "../apps/actions/signing.js";
import type * as apps_http from "../apps/http.js";
import type * as apps_index from "../apps/index.js";
import type * as apps_internal from "../apps/internal.js";
import type * as apps_references from "../apps/references.js";
import type * as apps_validators from "../apps/validators.js";
import type * as auth from "../auth.js";
import type * as billing_index from "../billing/index.js";
import type * as billing_persistence from "../billing/persistence.js";
import type * as boat_agentPair from "../boat/agentPair.js";
import type * as boat_deviceOperations from "../boat/deviceOperations.js";
import type * as boat_deviceSnapshots from "../boat/deviceSnapshots.js";
import type * as boat_runReadyRelease from "../boat/runReadyRelease.js";
import type * as boat_runReadyWorker from "../boat/runReadyWorker.js";
import type * as connections_actions_crypto from "../connections/actions/crypto.js";
import type * as connections_actions_oauth from "../connections/actions/oauth.js";
import type * as connections_apple_actions from "../connections/apple/actions.js";
import type * as connections_apple_appleApi from "../connections/apple/appleApi.js";
import type * as connections_apple_internal from "../connections/apple/internal.js";
import type * as connections_convex_index from "../connections/convex/index.js";
import type * as connections_convex_internal from "../connections/convex/internal.js";
import type * as connections_github_index from "../connections/github/index.js";
import type * as connections_github_internal from "../connections/github/internal.js";
import type * as connections_http from "../connections/http.js";
import type * as connections_index from "../connections/index.js";
import type * as connections_internal from "../connections/internal.js";
import type * as connections_validators from "../connections/validators.js";
import type * as deployments_actions from "../deployments/actions.js";
import type * as deployments_macosAppdrop from "../deployments/macosAppdrop.js";
import type * as deployments_macosAppdropHttp from "../deployments/macosAppdropHttp.js";
import type * as deployments_macosAppdropStore from "../deployments/macosAppdropStore.js";
import type * as deployments_appleHttp from "../deployments/appleHttp.js";
import type * as deployments_appleProduction from "../deployments/appleProduction.js";
import type * as deployments_convexRelay from "../deployments/convexRelay.js";
import type * as deployments_http from "../deployments/http.js";
import type * as deployments_internal from "../deployments/internal.js";
import type * as deployments_relayHttp from "../deployments/relayHttp.js";
import type * as deployments_validation from "../deployments/validation.js";
import type * as gateway_index from "../gateway/index.js";
import type * as http from "../http.js";
import type * as installer_internal from "../installer/internal.js";
import type * as lib_requireUserId from "../lib/requireUserId.js";
import type * as mcp from "../mcp.js";
import type * as previews_index from "../previews/index.js";
import type * as previews_internal from "../previews/internal.js";
import type * as previews_validators from "../previews/validators.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  "agent/actions/boat": typeof agent_actions_boat;
  "agent/actions/credentials": typeof agent_actions_credentials;
  "agent/actions/devices": typeof agent_actions_devices;
  "agent/actions/pairedDeviceClient": typeof agent_actions_pairedDeviceClient;
  "agent/actions/run": typeof agent_actions_run;
  "agent/actions/skillsV5": typeof agent_actions_skillsV5;
  "agent/actions/subq": typeof agent_actions_subq;
  "agent/actions/workspace": typeof agent_actions_workspace;
  "agent/http": typeof agent_http;
  "agent/index": typeof agent_index;
  "agent/internal": typeof agent_internal;
  "agent/validators": typeof agent_validators;
  "agent/workspaces": typeof agent_workspaces;
  app: typeof app;
  "apps/actions/convex": typeof apps_actions_convex;
  "apps/actions/create": typeof apps_actions_create;
  "apps/actions/github": typeof apps_actions_github;
  "apps/actions/provider": typeof apps_actions_provider;
  "apps/actions/remove": typeof apps_actions_remove;
  "apps/actions/signing": typeof apps_actions_signing;
  "apps/http": typeof apps_http;
  "apps/index": typeof apps_index;
  "apps/internal": typeof apps_internal;
  "apps/references": typeof apps_references;
  "apps/validators": typeof apps_validators;
  auth: typeof auth;
  "billing/index": typeof billing_index;
  "billing/persistence": typeof billing_persistence;
  "boat/agentPair": typeof boat_agentPair;
  "boat/deviceOperations": typeof boat_deviceOperations;
  "boat/deviceSnapshots": typeof boat_deviceSnapshots;
  "boat/runReadyRelease": typeof boat_runReadyRelease;
  "boat/runReadyWorker": typeof boat_runReadyWorker;
  "connections/actions/crypto": typeof connections_actions_crypto;
  "connections/actions/oauth": typeof connections_actions_oauth;
  "connections/apple/actions": typeof connections_apple_actions;
  "connections/apple/appleApi": typeof connections_apple_appleApi;
  "connections/apple/internal": typeof connections_apple_internal;
  "connections/convex/index": typeof connections_convex_index;
  "connections/convex/internal": typeof connections_convex_internal;
  "connections/github/index": typeof connections_github_index;
  "connections/github/internal": typeof connections_github_internal;
  "connections/http": typeof connections_http;
  "connections/index": typeof connections_index;
  "connections/internal": typeof connections_internal;
  "connections/validators": typeof connections_validators;
  "deployments/actions": typeof deployments_actions;
  "deployments/macosAppdrop": typeof deployments_macosAppdrop;
  "deployments/macosAppdropHttp": typeof deployments_macosAppdropHttp;
  "deployments/macosAppdropStore": typeof deployments_macosAppdropStore;
  "deployments/appleHttp": typeof deployments_appleHttp;
  "deployments/appleProduction": typeof deployments_appleProduction;
  "deployments/convexRelay": typeof deployments_convexRelay;
  "deployments/http": typeof deployments_http;
  "deployments/internal": typeof deployments_internal;
  "deployments/relayHttp": typeof deployments_relayHttp;
  "deployments/validation": typeof deployments_validation;
  "gateway/index": typeof gateway_index;
  http: typeof http;
  "installer/internal": typeof installer_internal;
  "lib/requireUserId": typeof lib_requireUserId;
  mcp: typeof mcp;
  "previews/index": typeof previews_index;
  "previews/internal": typeof previews_internal;
  "previews/validators": typeof previews_validators;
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
  auth: import("@convex-dev/auth/_generated/component.js").ComponentApi<"auth">;
  authPassword: import("@convex-dev/auth/components/password/_generated/component.js").ComponentApi<"authPassword">;
  authUsername: import("@convex-dev/auth/components/username/_generated/component.js").ComponentApi<"authUsername">;
  rateLimiter: import("@convex-dev/rate-limiter/_generated/component.js").ComponentApi<"rateLimiter">;
  mcp: import("@convex-dev/mcp/_generated/component.js").ComponentApi<"mcp">;
  agent: import("@convex-dev/agent/_generated/component.js").ComponentApi<"agent">;
  boat: import("@boatdev/convex/_generated/component.js").ComponentApi<"boat">;
};
