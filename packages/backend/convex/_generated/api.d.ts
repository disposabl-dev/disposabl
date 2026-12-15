/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as agent_fxRunner from "../agent/fxRunner.js";
import type * as agent_index from "../agent/index.js";
import type * as agent_internal from "../agent/internal.js";
import type * as agent_models from "../agent/models.js";
import type * as agent_persistence from "../agent/persistence.js";
import type * as agent_skills from "../agent/skills.js";
import type * as agent_workflow from "../agent/workflow.js";
import type * as apps_actions from "../apps/actions.js";
import type * as apps_index from "../apps/index.js";
import type * as apps_internal from "../apps/internal.js";
import type * as auth from "../auth.js";
import type * as connections_callback from "../connections/callback.js";
import type * as connections_flows from "../connections/flows.js";
import type * as connections_index from "../connections/index.js";
import type * as connections_internal from "../connections/internal.js";
import type * as connections_required from "../connections/required.js";
import type * as constants from "../constants.js";
import type * as deployments_feedback from "../deployments/feedback.js";
import type * as deployments_github from "../deployments/github.js";
import type * as deployments_index from "../deployments/index.js";
import type * as deployments_internal from "../deployments/internal.js";
import type * as feedback from "../feedback.js";
import type * as files from "../files.js";
import type * as gateway_index from "../gateway/index.js";
import type * as http from "../http.js";
import type * as lib_convex from "../lib/convex.js";
import type * as lib_crypto from "../lib/crypto.js";
import type * as lib_domains from "../lib/domains.js";
import type * as lib_errors from "../lib/errors.js";
import type * as lib_github from "../lib/github.js";
import type * as lib_oauth from "../lib/oauth.js";
import type * as lib_secretsNode from "../lib/secretsNode.js";
import type * as platformKeys from "../platformKeys.js";
import type * as previews_index from "../previews/index.js";
import type * as previews_internal from "../previews/internal.js";
import type * as users from "../users.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  "agent/fxRunner": typeof agent_fxRunner;
  "agent/index": typeof agent_index;
  "agent/internal": typeof agent_internal;
  "agent/models": typeof agent_models;
  "agent/persistence": typeof agent_persistence;
  "agent/skills": typeof agent_skills;
  "agent/workflow": typeof agent_workflow;
  "apps/actions": typeof apps_actions;
  "apps/index": typeof apps_index;
  "apps/internal": typeof apps_internal;
  auth: typeof auth;
  "connections/callback": typeof connections_callback;
  "connections/flows": typeof connections_flows;
  "connections/index": typeof connections_index;
  "connections/internal": typeof connections_internal;
  "connections/required": typeof connections_required;
  constants: typeof constants;
  "deployments/feedback": typeof deployments_feedback;
  "deployments/github": typeof deployments_github;
  "deployments/index": typeof deployments_index;
  "deployments/internal": typeof deployments_internal;
  feedback: typeof feedback;
  files: typeof files;
  "gateway/index": typeof gateway_index;
  http: typeof http;
  "lib/convex": typeof lib_convex;
  "lib/crypto": typeof lib_crypto;
  "lib/domains": typeof lib_domains;
  "lib/errors": typeof lib_errors;
  "lib/github": typeof lib_github;
  "lib/oauth": typeof lib_oauth;
  "lib/secretsNode": typeof lib_secretsNode;
  platformKeys: typeof platformKeys;
  "previews/index": typeof previews_index;
  "previews/internal": typeof previews_internal;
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
  agent: import("@convex-dev/agent/_generated/component.js").ComponentApi<"agent">;
  boat: import("@boatdev/convex/_generated/component.js").ComponentApi<"boat">;
  workflow: import("@convex-dev/workflow/_generated/component.js").ComponentApi<"workflow">;
  mcp: import("@convex-dev/mcp/_generated/component.js").ComponentApi<"mcp">;
  staticHosting: import("@convex-dev/static-hosting/_generated/component.js").ComponentApi<"staticHosting">;
  macosHosting: import("@convex-dev/static-hosting/_generated/component.js").ComponentApi<"macosHosting">;
  otaHosting: import("@convex-dev/static-hosting/_generated/component.js").ComponentApi<"otaHosting">;
  files: import("@disposabl/kit/server/files/_generated/component.js").ComponentApi<"files">;
};
