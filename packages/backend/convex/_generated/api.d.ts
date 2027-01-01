/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as agent_cubicleClient from "../agent/cubicleClient.js";
import type * as agent_imageGen from "../agent/imageGen.js";
import type * as agent_index from "../agent/index.js";
import type * as agent_internal from "../agent/internal.js";
import type * as agent_openRouter from "../agent/openRouter.js";
import type * as agent_runner from "../agent/runner.js";
import type * as agent_sandbox from "../agent/sandbox.js";
import type * as agent_sandboxCore from "../agent/sandboxCore.js";
import type * as agent_sandboxProvider from "../agent/sandboxProvider.js";
import type * as agent_toolchainSync from "../agent/toolchainSync.js";
import type * as agent_webSearch from "../agent/webSearch.js";
import type * as apps_access from "../apps/access.js";
import type * as apps_index from "../apps/index.js";
import type * as apps_internal from "../apps/internal.js";
import type * as apps_machine from "../apps/machine.js";
import type * as apps_workers from "../apps/workers.js";
import type * as auth from "../auth.js";
import type * as billing from "../billing.js";
import type * as canvas from "../canvas.js";
import type * as connections_flows from "../connections/flows.js";
import type * as connections_index from "../connections/index.js";
import type * as connections_internal from "../connections/internal.js";
import type * as connections_machine from "../connections/machine.js";
import type * as constants from "../constants.js";
import type * as crons from "../crons.js";
import type * as deployments_github from "../deployments/github.js";
import type * as deployments_index from "../deployments/index.js";
import type * as deployments_internal from "../deployments/internal.js";
import type * as deployments_machine from "../deployments/machine.js";
import type * as deployments_retention from "../deployments/retention.js";
import type * as domains_index from "../domains/index.js";
import type * as domains_internal from "../domains/internal.js";
import type * as domains_machine from "../domains/machine.js";
import type * as features from "../features.js";
import type * as feedback from "../feedback.js";
import type * as feedbackRelay from "../feedbackRelay.js";
import type * as files from "../files.js";
import type * as functions from "../functions.js";
import type * as gateway_index from "../gateway/index.js";
import type * as http from "../http.js";
import type * as lib_account from "../lib/account.js";
import type * as lib_aiTool from "../lib/aiTool.js";
import type * as lib_apple from "../lib/apple.js";
import type * as lib_cloudflare from "../lib/cloudflare.js";
import type * as lib_convex from "../lib/convex.js";
import type * as lib_core from "../lib/core.js";
import type * as lib_crypto from "../lib/crypto.js";
import type * as lib_domains from "../lib/domains.js";
import type * as lib_github from "../lib/github.js";
import type * as lib_google from "../lib/google.js";
import type * as lib_googleCloud from "../lib/googleCloud.js";
import type * as lib_oauth from "../lib/oauth.js";
import type * as lib_pushProvisioning from "../lib/pushProvisioning.js";
import type * as lib_relay from "../lib/relay.js";
import type * as lib_secretsNode from "../lib/secretsNode.js";
import type * as machines from "../machines.js";
import type * as analytics_index from "../analytics/index.js";
import type * as analytics_internal from "../analytics/internal.js";
import type * as analytics_runtime from "../analytics/runtime.js";
import type * as notifications_index from "../notifications/index.js";
import type * as notifications_internal from "../notifications/internal.js";
import type * as notifications_machine from "../notifications/machine.js";
import type * as notifications_relay from "../notifications/relay.js";
import type * as notifications_sender from "../notifications/sender.js";
import type * as payments from "../payments.js";
import type * as platformKeys from "../platformKeys.js";
import type * as previews_index from "../previews/index.js";
import type * as previews_internal from "../previews/internal.js";
import type * as previews_machine from "../previews/machine.js";
import type * as publish_actions from "../publish/actions.js";
import type * as publish_index from "../publish/index.js";
import type * as publish_internal from "../publish/internal.js";
import type * as publish_machine from "../publish/machine.js";
import type * as publish_mail from "../publish/mail.js";
import type * as publish_rateLimits from "../publish/rateLimits.js";
import type * as publish_shared from "../publish/shared.js";
import type * as publish_webhooks from "../publish/webhooks.js";
import type * as states from "../states.js";
import type * as usage from "../usage.js";
import type * as users from "../users.js";
import type * as viewer from "../viewer.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  "agent/cubicleClient": typeof agent_cubicleClient;
  "agent/imageGen": typeof agent_imageGen;
  "agent/index": typeof agent_index;
  "agent/internal": typeof agent_internal;
  "agent/openRouter": typeof agent_openRouter;
  "agent/runner": typeof agent_runner;
  "agent/sandbox": typeof agent_sandbox;
  "agent/sandboxCore": typeof agent_sandboxCore;
  "agent/sandboxProvider": typeof agent_sandboxProvider;
  "agent/toolchainSync": typeof agent_toolchainSync;
  "agent/webSearch": typeof agent_webSearch;
  "apps/access": typeof apps_access;
  "apps/index": typeof apps_index;
  "apps/internal": typeof apps_internal;
  "apps/machine": typeof apps_machine;
  "apps/workers": typeof apps_workers;
  auth: typeof auth;
  billing: typeof billing;
  canvas: typeof canvas;
  "connections/flows": typeof connections_flows;
  "connections/index": typeof connections_index;
  "connections/internal": typeof connections_internal;
  "connections/machine": typeof connections_machine;
  constants: typeof constants;
  crons: typeof crons;
  "deployments/github": typeof deployments_github;
  "deployments/index": typeof deployments_index;
  "deployments/internal": typeof deployments_internal;
  "deployments/machine": typeof deployments_machine;
  "deployments/retention": typeof deployments_retention;
  "domains/index": typeof domains_index;
  "domains/internal": typeof domains_internal;
  "domains/machine": typeof domains_machine;
  features: typeof features;
  feedback: typeof feedback;
  feedbackRelay: typeof feedbackRelay;
  files: typeof files;
  functions: typeof functions;
  "gateway/index": typeof gateway_index;
  http: typeof http;
  "lib/account": typeof lib_account;
  "lib/aiTool": typeof lib_aiTool;
  "lib/apple": typeof lib_apple;
  "lib/cloudflare": typeof lib_cloudflare;
  "lib/convex": typeof lib_convex;
  "lib/core": typeof lib_core;
  "lib/crypto": typeof lib_crypto;
  "lib/domains": typeof lib_domains;
  "lib/github": typeof lib_github;
  "lib/google": typeof lib_google;
  "lib/googleCloud": typeof lib_googleCloud;
  "lib/oauth": typeof lib_oauth;
  "lib/pushProvisioning": typeof lib_pushProvisioning;
  "lib/relay": typeof lib_relay;
  "lib/secretsNode": typeof lib_secretsNode;
  machines: typeof machines;
  "analytics/index": typeof analytics_index;
  "analytics/internal": typeof analytics_internal;
  "analytics/runtime": typeof analytics_runtime;
  "notifications/index": typeof notifications_index;
  "notifications/internal": typeof notifications_internal;
  "notifications/machine": typeof notifications_machine;
  "notifications/relay": typeof notifications_relay;
  "notifications/sender": typeof notifications_sender;
  payments: typeof payments;
  platformKeys: typeof platformKeys;
  "previews/index": typeof previews_index;
  "previews/internal": typeof previews_internal;
  "previews/machine": typeof previews_machine;
  "publish/actions": typeof publish_actions;
  "publish/index": typeof publish_index;
  "publish/internal": typeof publish_internal;
  "publish/machine": typeof publish_machine;
  "publish/mail": typeof publish_mail;
  "publish/rateLimits": typeof publish_rateLimits;
  "publish/shared": typeof publish_shared;
  "publish/webhooks": typeof publish_webhooks;
  states: typeof states;
  usage: typeof usage;
  users: typeof users;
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
  agent: import("../components/agent/_generated/component.js").ComponentApi<"agent">;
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
  posthog: import("@posthog/convex/_generated/component.js").ComponentApi<"posthog">;
};
