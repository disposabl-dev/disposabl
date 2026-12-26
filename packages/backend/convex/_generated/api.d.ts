/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as apps_actions from "../apps/actions.js";
import type * as apps_index from "../apps/index.js";
import type * as apps_internal from "../apps/internal.js";
import type * as apps_settings from "../apps/settings.js";
import type * as auth from "../auth.js";
import type * as constants from "../constants.js";
import type * as crons from "../crons.js";
import type * as deployments_feedback from "../deployments/feedback.js";
import type * as deployments_github from "../deployments/github.js";
import type * as deployments_index from "../deployments/index.js";
import type * as deployments_internal from "../deployments/internal.js";
import type * as deployments_machine from "../deployments/machine.js";
import type * as feedback from "../feedback.js";
import type * as files from "../files.js";
import type * as functions from "../functions.js";
import type * as gateway_index from "../gateway/index.js";
import type * as http from "../http.js";
import type * as lib_convex from "../lib/convex.js";
import type * as lib_core from "../lib/core.js";
import type * as lib_github from "../lib/github.js";
import type * as lib_secretsNode from "../lib/secretsNode.js";
import type * as machines from "../machines.js";
import type * as payments from "../payments.js";
import type * as platformKeys from "../platformKeys.js";
import type * as previews_index from "../previews/index.js";
import type * as previews_internal from "../previews/internal.js";
import type * as previews_machine from "../previews/machine.js";
import type * as publishing_index from "../publishing/index.js";
import type * as publishing_media from "../publishing/media.js";
import type * as states from "../states.js";
import type * as telemetry from "../telemetry.js";
import type * as v2_agent_cubicleClient from "../v2/agent/cubicleClient.js";
import type * as v2_agent_index from "../v2/agent/index.js";
import type * as v2_agent_internal from "../v2/agent/internal.js";
import type * as v2_agent_openRouter from "../v2/agent/openRouter.js";
import type * as v2_agent_runner from "../v2/agent/runner.js";
import type * as v2_agent_sandbox from "../v2/agent/sandbox.js";
import type * as v2_agent_sandboxProvider from "../v2/agent/sandboxProvider.js";
import type * as v2_agent_toolchainSync from "../v2/agent/toolchainSync.js";
import type * as v2_agent_webSearch from "../v2/agent/webSearch.js";
import type * as v2_apps_index from "../v2/apps/index.js";
import type * as v2_apps_internal from "../v2/apps/internal.js";
import type * as v2_apps_machine from "../v2/apps/machine.js";
import type * as v2_apps_workers from "../v2/apps/workers.js";
import type * as v2_billing from "../v2/billing.js";
import type * as v2_canvas from "../v2/canvas.js";
import type * as v2_connections_flows from "../v2/connections/flows.js";
import type * as v2_connections_index from "../v2/connections/index.js";
import type * as v2_connections_internal from "../v2/connections/internal.js";
import type * as v2_connections_machine from "../v2/connections/machine.js";
import type * as v2_deployments_index from "../v2/deployments/index.js";
import type * as v2_deployments_internal from "../v2/deployments/internal.js";
import type * as v2_deployments_machine from "../v2/deployments/machine.js";
import type * as v2_domains_index from "../v2/domains/index.js";
import type * as v2_domains_internal from "../v2/domains/internal.js";
import type * as v2_domains_machine from "../v2/domains/machine.js";
import type * as v2_health from "../v2/health.js";
import type * as v2_lib_account from "../v2/lib/account.js";
import type * as v2_lib_apple from "../v2/lib/apple.js";
import type * as v2_lib_cloudflare from "../v2/lib/cloudflare.js";
import type * as v2_lib_convex from "../v2/lib/convex.js";
import type * as v2_lib_crypto from "../v2/lib/crypto.js";
import type * as v2_lib_domains from "../v2/lib/domains.js";
import type * as v2_lib_github from "../v2/lib/github.js";
import type * as v2_lib_google from "../v2/lib/google.js";
import type * as v2_previews_index from "../v2/previews/index.js";
import type * as v2_previews_internal from "../v2/previews/internal.js";
import type * as v2_previews_machine from "../v2/previews/machine.js";
import type * as v2_users from "../v2/users.js";
import type * as viewer from "../viewer.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  "apps/actions": typeof apps_actions;
  "apps/index": typeof apps_index;
  "apps/internal": typeof apps_internal;
  "apps/settings": typeof apps_settings;
  auth: typeof auth;
  constants: typeof constants;
  crons: typeof crons;
  "deployments/feedback": typeof deployments_feedback;
  "deployments/github": typeof deployments_github;
  "deployments/index": typeof deployments_index;
  "deployments/internal": typeof deployments_internal;
  "deployments/machine": typeof deployments_machine;
  feedback: typeof feedback;
  files: typeof files;
  functions: typeof functions;
  "gateway/index": typeof gateway_index;
  http: typeof http;
  "lib/convex": typeof lib_convex;
  "lib/core": typeof lib_core;
  "lib/github": typeof lib_github;
  "lib/secretsNode": typeof lib_secretsNode;
  machines: typeof machines;
  payments: typeof payments;
  platformKeys: typeof platformKeys;
  "previews/index": typeof previews_index;
  "previews/internal": typeof previews_internal;
  "previews/machine": typeof previews_machine;
  "publishing/index": typeof publishing_index;
  "publishing/media": typeof publishing_media;
  states: typeof states;
  telemetry: typeof telemetry;
  "v2/agent/cubicleClient": typeof v2_agent_cubicleClient;
  "v2/agent/index": typeof v2_agent_index;
  "v2/agent/internal": typeof v2_agent_internal;
  "v2/agent/openRouter": typeof v2_agent_openRouter;
  "v2/agent/runner": typeof v2_agent_runner;
  "v2/agent/sandbox": typeof v2_agent_sandbox;
  "v2/agent/sandboxProvider": typeof v2_agent_sandboxProvider;
  "v2/agent/toolchainSync": typeof v2_agent_toolchainSync;
  "v2/agent/webSearch": typeof v2_agent_webSearch;
  "v2/apps/index": typeof v2_apps_index;
  "v2/apps/internal": typeof v2_apps_internal;
  "v2/apps/machine": typeof v2_apps_machine;
  "v2/apps/workers": typeof v2_apps_workers;
  "v2/billing": typeof v2_billing;
  "v2/canvas": typeof v2_canvas;
  "v2/connections/flows": typeof v2_connections_flows;
  "v2/connections/index": typeof v2_connections_index;
  "v2/connections/internal": typeof v2_connections_internal;
  "v2/connections/machine": typeof v2_connections_machine;
  "v2/deployments/index": typeof v2_deployments_index;
  "v2/deployments/internal": typeof v2_deployments_internal;
  "v2/deployments/machine": typeof v2_deployments_machine;
  "v2/domains/index": typeof v2_domains_index;
  "v2/domains/internal": typeof v2_domains_internal;
  "v2/domains/machine": typeof v2_domains_machine;
  "v2/health": typeof v2_health;
  "v2/lib/account": typeof v2_lib_account;
  "v2/lib/apple": typeof v2_lib_apple;
  "v2/lib/cloudflare": typeof v2_lib_cloudflare;
  "v2/lib/convex": typeof v2_lib_convex;
  "v2/lib/crypto": typeof v2_lib_crypto;
  "v2/lib/domains": typeof v2_lib_domains;
  "v2/lib/github": typeof v2_lib_github;
  "v2/lib/google": typeof v2_lib_google;
  "v2/previews/index": typeof v2_previews_index;
  "v2/previews/internal": typeof v2_previews_internal;
  "v2/previews/machine": typeof v2_previews_machine;
  "v2/users": typeof v2_users;
  viewer: typeof viewer;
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
  authEmail: import("@convex-dev/auth/components/email/_generated/component.js").ComponentApi<"authEmail">;
  resend: import("@convex-dev/resend/_generated/component.js").ComponentApi<"resend">;
  authUsername: import("@convex-dev/auth/components/username/_generated/component.js").ComponentApi<"authUsername">;
  authGoogle: import("@convex-dev/auth/components/google/_generated/component.js").ComponentApi<"authGoogle">;
  authApple: import("@convex-dev/auth/components/apple/_generated/component.js").ComponentApi<"authApple">;
  agentV2: import("../v2/components/agent/_generated/component.js").ComponentApi<"agentV2">;
  aiBudget: import("@convex-dev/ai-budget/_generated/component.js").ComponentApi<"aiBudget">;
  boat: import("@boatdev/convex/_generated/component.js").ComponentApi<"boat">;
  mcp: import("@convex-dev/mcp/_generated/component.js").ComponentApi<"mcp">;
  rateLimiter: import("@convex-dev/rate-limiter/_generated/component.js").ComponentApi<"rateLimiter">;
  stateMachines: import("@convex-dev/state-machines/_generated/component.js").ComponentApi<"stateMachines">;
  appProvisioning: import("@convex-dev/workpool/_generated/component.js").ComponentApi<"appProvisioning">;
  staticHosting: import("@convex-dev/static-hosting/_generated/component.js").ComponentApi<"staticHosting">;
  macosHosting: import("@convex-dev/static-hosting/_generated/component.js").ComponentApi<"macosHosting">;
  otaHosting: import("@convex-dev/static-hosting/_generated/component.js").ComponentApi<"otaHosting">;
  files: import("@disposabl/kit/server/files/_generated/component.js").ComponentApi<"files">;
  publishing: import("../components/publishing/_generated/component.js").ComponentApi<"publishing">;
};
