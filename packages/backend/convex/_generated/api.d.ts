/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as agent_config from "../agent/config.js";
import type * as agent_cubicleActions from "../agent/cubicleActions.js";
import type * as agent_cubicleClient from "../agent/cubicleClient.js";
import type * as agent_cubicleStore from "../agent/cubicleStore.js";
import type * as agent_fxRunner from "../agent/fxRunner.js";
import type * as agent_index from "../agent/index.js";
import type * as agent_internal from "../agent/internal.js";
import type * as agent_machine from "../agent/machine.js";
import type * as agent_persistence from "../agent/persistence.js";
import type * as agent_revylMcp from "../agent/revylMcp.js";
import type * as agent_sandbox from "../agent/sandbox.js";
import type * as agent_sandboxProvider from "../agent/sandboxProvider.js";
import type * as agent_toolchainSync from "../agent/toolchainSync.js";
import type * as agent_workflow from "../agent/workflow.js";
import type * as apps_actions from "../apps/actions.js";
import type * as apps_index from "../apps/index.js";
import type * as apps_internal from "../apps/internal.js";
import type * as apps_secrets from "../apps/secrets.js";
import type * as apps_settings from "../apps/settings.js";
import type * as auth from "../auth.js";
import type * as connections_auth from "../connections/auth.js";
import type * as connections_flows from "../connections/flows.js";
import type * as connections_index from "../connections/index.js";
import type * as connections_internal from "../connections/internal.js";
import type * as connections_machine from "../connections/machine.js";
import type * as connections_stores from "../connections/stores.js";
import type * as constants from "../constants.js";
import type * as crons from "../crons.js";
import type * as deployments_feedback from "../deployments/feedback.js";
import type * as deployments_github from "../deployments/github.js";
import type * as deployments_index from "../deployments/index.js";
import type * as deployments_internal from "../deployments/internal.js";
import type * as deployments_machine from "../deployments/machine.js";
import type * as devices_internal from "../devices/internal.js";
import type * as devices_node from "../devices/node.js";
import type * as domains_index from "../domains/index.js";
import type * as domains_internal from "../domains/internal.js";
import type * as domains_machine from "../domains/machine.js";
import type * as feedback from "../feedback.js";
import type * as files from "../files.js";
import type * as functions from "../functions.js";
import type * as gateway_index from "../gateway/index.js";
import type * as http from "../http.js";
import type * as lib_convex from "../lib/convex.js";
import type * as lib_core from "../lib/core.js";
import type * as lib_domains from "../lib/domains.js";
import type * as lib_github from "../lib/github.js";
import type * as lib_secretsNode from "../lib/secretsNode.js";
import type * as machines from "../machines.js";
import type * as metering from "../metering.js";
import type * as payments from "../payments.js";
import type * as platformKeys from "../platformKeys.js";
import type * as previews_index from "../previews/index.js";
import type * as previews_internal from "../previews/internal.js";
import type * as previews_machine from "../previews/machine.js";
import type * as publishing_index from "../publishing/index.js";
import type * as publishing_media from "../publishing/media.js";
import type * as states from "../states.js";
import type * as stores from "../stores.js";
import type * as telemetry from "../telemetry.js";
import type * as testStore from "../testStore.js";
import type * as users from "../users.js";
import type * as v2_agent from "../v2/agent.js";
import type * as v2_billing from "../v2/billing.js";
import type * as v2_health from "../v2/health.js";
import type * as v2_lib_boat from "../v2/lib/boat.js";
import type * as v2_lib_budget from "../v2/lib/budget.js";
import type * as v2_lib_cubicle from "../v2/lib/cubicle.js";
import type * as v2_lib_disposabl from "../v2/lib/disposabl.js";
import type * as v2_lib_files from "../v2/lib/files.js";
import type * as v2_lib_openRouter from "../v2/lib/openRouter.js";
import type * as v2_lib_output from "../v2/lib/output.js";
import type * as v2_lib_sandbox from "../v2/lib/sandbox.js";
import type * as v2_lib_sandboxCommon from "../v2/lib/sandboxCommon.js";
import type * as v2_lib_ssh from "../v2/lib/ssh.js";
import type * as v2_runner from "../v2/runner.js";
import type * as v2_tools_bash from "../v2/tools/bash.js";
import type * as v2_tools_parallel from "../v2/tools/parallel.js";
import type * as v2_tools_webSearch from "../v2/tools/webSearch.js";
import type * as viewer from "../viewer.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  "agent/config": typeof agent_config;
  "agent/cubicleActions": typeof agent_cubicleActions;
  "agent/cubicleClient": typeof agent_cubicleClient;
  "agent/cubicleStore": typeof agent_cubicleStore;
  "agent/fxRunner": typeof agent_fxRunner;
  "agent/index": typeof agent_index;
  "agent/internal": typeof agent_internal;
  "agent/machine": typeof agent_machine;
  "agent/persistence": typeof agent_persistence;
  "agent/revylMcp": typeof agent_revylMcp;
  "agent/sandbox": typeof agent_sandbox;
  "agent/sandboxProvider": typeof agent_sandboxProvider;
  "agent/toolchainSync": typeof agent_toolchainSync;
  "agent/workflow": typeof agent_workflow;
  "apps/actions": typeof apps_actions;
  "apps/index": typeof apps_index;
  "apps/internal": typeof apps_internal;
  "apps/secrets": typeof apps_secrets;
  "apps/settings": typeof apps_settings;
  auth: typeof auth;
  "connections/auth": typeof connections_auth;
  "connections/flows": typeof connections_flows;
  "connections/index": typeof connections_index;
  "connections/internal": typeof connections_internal;
  "connections/machine": typeof connections_machine;
  "connections/stores": typeof connections_stores;
  constants: typeof constants;
  crons: typeof crons;
  "deployments/feedback": typeof deployments_feedback;
  "deployments/github": typeof deployments_github;
  "deployments/index": typeof deployments_index;
  "deployments/internal": typeof deployments_internal;
  "deployments/machine": typeof deployments_machine;
  "devices/internal": typeof devices_internal;
  "devices/node": typeof devices_node;
  "domains/index": typeof domains_index;
  "domains/internal": typeof domains_internal;
  "domains/machine": typeof domains_machine;
  feedback: typeof feedback;
  files: typeof files;
  functions: typeof functions;
  "gateway/index": typeof gateway_index;
  http: typeof http;
  "lib/convex": typeof lib_convex;
  "lib/core": typeof lib_core;
  "lib/domains": typeof lib_domains;
  "lib/github": typeof lib_github;
  "lib/secretsNode": typeof lib_secretsNode;
  machines: typeof machines;
  metering: typeof metering;
  payments: typeof payments;
  platformKeys: typeof platformKeys;
  "previews/index": typeof previews_index;
  "previews/internal": typeof previews_internal;
  "previews/machine": typeof previews_machine;
  "publishing/index": typeof publishing_index;
  "publishing/media": typeof publishing_media;
  states: typeof states;
  stores: typeof stores;
  telemetry: typeof telemetry;
  testStore: typeof testStore;
  users: typeof users;
  "v2/agent": typeof v2_agent;
  "v2/billing": typeof v2_billing;
  "v2/health": typeof v2_health;
  "v2/lib/boat": typeof v2_lib_boat;
  "v2/lib/budget": typeof v2_lib_budget;
  "v2/lib/cubicle": typeof v2_lib_cubicle;
  "v2/lib/disposabl": typeof v2_lib_disposabl;
  "v2/lib/files": typeof v2_lib_files;
  "v2/lib/openRouter": typeof v2_lib_openRouter;
  "v2/lib/output": typeof v2_lib_output;
  "v2/lib/sandbox": typeof v2_lib_sandbox;
  "v2/lib/sandboxCommon": typeof v2_lib_sandboxCommon;
  "v2/lib/ssh": typeof v2_lib_ssh;
  "v2/runner": typeof v2_runner;
  "v2/tools/bash": typeof v2_tools_bash;
  "v2/tools/parallel": typeof v2_tools_parallel;
  "v2/tools/webSearch": typeof v2_tools_webSearch;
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
  agent: import("@convex-dev/agent/_generated/component.js").ComponentApi<"agent">;
  agentV2: import("../v2/components/agent/_generated/component.js").ComponentApi<"agentV2">;
  aiBudget: import("@convex-dev/ai-budget/_generated/component.js").ComponentApi<"aiBudget">;
  boat: import("@boatdev/convex/_generated/component.js").ComponentApi<"boat">;
  workflow: import("@convex-dev/workflow/_generated/component.js").ComponentApi<"workflow">;
  mcp: import("@convex-dev/mcp/_generated/component.js").ComponentApi<"mcp">;
  stateMachines: import("@convex-dev/state-machines/_generated/component.js").ComponentApi<"stateMachines">;
  staticHosting: import("@convex-dev/static-hosting/_generated/component.js").ComponentApi<"staticHosting">;
  macosHosting: import("@convex-dev/static-hosting/_generated/component.js").ComponentApi<"macosHosting">;
  otaHosting: import("@convex-dev/static-hosting/_generated/component.js").ComponentApi<"otaHosting">;
  files: import("@disposabl/kit/server/files/_generated/component.js").ComponentApi<"files">;
  publishing: import("../components/publishing/_generated/component.js").ComponentApi<"publishing">;
};
