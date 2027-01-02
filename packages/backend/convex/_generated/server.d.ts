/* eslint-disable */
/**
 * Generated utilities for implementing server-side Convex query and mutation functions.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import {
  ActionBuilder,
  HttpActionBuilder,
  MutationBuilder,
  QueryBuilder,
  GenericActionCtx,
  GenericMutationCtx,
  GenericQueryCtx,
  GenericDatabaseReader,
  GenericDatabaseWriter,
} from "convex/server";
import type { DataModel } from "./dataModel.js";

/**
 * Typesafe environment variables.
 *
 * This includes platform-provided env vars and any variables declared in
 * `convex.config.ts`.
 */
type Env = {
  readonly CONVEX_CLOUD_URL: string;
  readonly CONVEX_SITE_URL: string;
  readonly APP_STORE_ISSUER_ID: string | undefined;
  readonly APP_STORE_KEY_ID: string | undefined;
  readonly APP_STORE_PRIVATE_KEY: string | undefined;
  readonly AUTH_APPLE_CLIENT_ID: string | undefined;
  readonly AUTH_APPLE_KEY_ID: string | undefined;
  readonly AUTH_APPLE_PRIVATE_KEY: string | undefined;
  readonly AUTH_APPLE_TEAM_ID: string | undefined;
  readonly AUTH_EMAIL_FROM: string | undefined;
  readonly AUTH_GOOGLE_CLIENT_ID: string | undefined;
  readonly AUTH_GOOGLE_CLIENT_SECRET: string | undefined;
  readonly AUTUMN_SECRET_KEY: string | undefined;
  readonly B2_ACCESS_KEY_ID: string | undefined;
  readonly B2_BUCKET: string | undefined;
  readonly B2_ENDPOINT: string | undefined;
  readonly B2_SECRET_ACCESS_KEY: string | undefined;
  readonly BOAT_API_KEY: string;
  readonly BOAT_WEBHOOK_SECRET: string | undefined;
  readonly CLOUDFLARE_ACCOUNT_ID: string | undefined;
  readonly CLOUDFLARE_API_TOKEN: string | undefined;
  readonly CLOUDFLARE_OAUTH_CLIENT_ID: string | undefined;
  readonly CLOUDFLARE_OAUTH_CLIENT_SECRET: string | undefined;
  readonly CONNECTIONS_ENCRYPTION_KEY: string | undefined;
  readonly CONVEX_OAUTH_CLIENT_ID: string | undefined;
  readonly CONVEX_OAUTH_CLIENT_SECRET: string | undefined;
  readonly CONVEX_PREVIEW_NAME: string | undefined;
  readonly CUBICLE_API_KEY: string | undefined;
  readonly CUBICLE_API_URL: string | undefined;
  readonly CUBICLE_BASE_IMAGE: string | undefined;
  readonly CUBICLE_ORG: string | undefined;
  readonly CUBICLE_SANDBOX_SIZE: string | undefined;
  readonly CUBICLE_SNAPSHOT_ID: string | undefined;
  readonly CUBICLE_SSH_PRIVATE_KEY: string | undefined;
  readonly DISPOSABL_ENV: string | undefined;
  readonly DISPOSABL_SANDBOX_PROVIDER: string | undefined;
  readonly DISPOSABL_SANDBOX_SNAPSHOT: string | undefined;
  readonly DISPOSABL_SITE_URL: string | undefined;
  readonly FEEDBACK_GITHUB_REPO: string | undefined;
  readonly GITHUB_APP_PRIVATE_KEY: string | undefined;
  readonly GITHUB_CLIENT_ID: string | undefined;
  readonly GITHUB_CLIENT_SECRET: string | undefined;
  readonly GITHUB_TOKEN: string | undefined;
  readonly GITHUB_WEBHOOK_SECRET: string | undefined;
  readonly GOOGLE_CLOUD_OAUTH_CLIENT_ID: string | undefined;
  readonly GOOGLE_CLOUD_OAUTH_CLIENT_SECRET: string | undefined;
  readonly POSTHOG_CIMD_VERIFICATION_TOKEN: string | undefined;
  readonly POSTHOG_DISABLED: string | undefined;
  readonly POSTHOG_DISABLE_LOCAL_EVALUATION: string | undefined;
  readonly POSTHOG_FLAGS_POLLING_INTERVAL_SECONDS: string | undefined;
  readonly POSTHOG_HOST: string | undefined;
  readonly POSTHOG_OAUTH_CLIENT_ID: string | undefined;
  readonly POSTHOG_OAUTH_CLIENT_SECRET: string | undefined;
  readonly POSTHOG_PERSONAL_API_KEY: string | undefined;
  readonly POSTHOG_PROJECT_TOKEN: string | undefined;
  readonly GOOGLE_PLAY_SERVICE_ACCOUNT: string | undefined;
  readonly OPENROUTER_API_KEY: string;
  readonly PARALLEL_API_KEY: string | undefined;
  readonly PEACH_API_KEY: string | undefined;
  readonly R2_ACCESS_KEY_ID: string | undefined;
  readonly R2_BUCKET: string | undefined;
  readonly R2_ENDPOINT: string | undefined;
  readonly R2_SECRET_ACCESS_KEY: string | undefined;
  readonly RESEND_API_KEY: string | undefined;
  readonly RESEND_INBOUND_DOMAIN: string | undefined;
  readonly RESEND_WEBHOOK_SECRET: string | undefined;
  readonly STORE_WEBHOOK_SECRET: string | undefined;
};

/**
 * Define a query in this Convex app's public API.
 *
 * This function will be allowed to read your Convex database and will be accessible from the client.
 *
 * @param func - The query function. It receives a {@link QueryCtx} as its first argument.
 * @returns The wrapped query. Include this as an `export` to name it and make it accessible.
 */
export declare const query: QueryBuilder<DataModel, "public">;

/**
 * Define a query that is only accessible from other Convex functions (but not from the client).
 *
 * This function will be allowed to read from your Convex database. It will not be accessible from the client.
 *
 * @param func - The query function. It receives a {@link QueryCtx} as its first argument.
 * @returns The wrapped query. Include this as an `export` to name it and make it accessible.
 */
export declare const internalQuery: QueryBuilder<DataModel, "internal">;

/**
 * Define a mutation in this Convex app's public API.
 *
 * This function will be allowed to modify your Convex database and will be accessible from the client.
 *
 * @param func - The mutation function. It receives a {@link MutationCtx} as its first argument.
 * @returns The wrapped mutation. Include this as an `export` to name it and make it accessible.
 */
export declare const mutation: MutationBuilder<DataModel, "public">;

/**
 * Define a mutation that is only accessible from other Convex functions (but not from the client).
 *
 * This function will be allowed to modify your Convex database. It will not be accessible from the client.
 *
 * @param func - The mutation function. It receives a {@link MutationCtx} as its first argument.
 * @returns The wrapped mutation. Include this as an `export` to name it and make it accessible.
 */
export declare const internalMutation: MutationBuilder<DataModel, "internal">;

/**
 * Define an action in this Convex app's public API.
 *
 * An action is a function which can execute any JavaScript code, including non-deterministic
 * code and code with side-effects, like calling third-party services.
 * They can be run in Convex's JavaScript environment or in Node.js using the "use node" directive.
 * They can interact with the database indirectly by calling queries and mutations using the {@link ActionCtx}.
 *
 * @param func - The action. It receives an {@link ActionCtx} as its first argument.
 * @returns The wrapped action. Include this as an `export` to name it and make it accessible.
 */
export declare const action: ActionBuilder<DataModel, "public">;

/**
 * Define an action that is only accessible from other Convex functions (but not from the client).
 *
 * @param func - The function. It receives an {@link ActionCtx} as its first argument.
 * @returns The wrapped function. Include this as an `export` to name it and make it accessible.
 */
export declare const internalAction: ActionBuilder<DataModel, "internal">;

/**
 * Define an HTTP action.
 *
 * The wrapped function will be used to respond to HTTP requests received
 * by a Convex deployment if the requests matches the path and method where
 * this action is routed. Be sure to route your httpAction in `convex/http.js`.
 *
 * @param func - The function. It receives an {@link ActionCtx} as its first argument
 * and a Fetch API `Request` object as its second.
 * @returns The wrapped function. Import this function from `convex/http.js` and route it to hook it up.
 */
export declare const httpAction: HttpActionBuilder;

/**
 * Typesafe environment variables.
 *
 * This includes platform-provided env vars and any variables declared in
 * `convex.config.ts`.
 */
export declare const env: Env;

/**
 * A set of services for use within Convex query functions.
 *
 * The query context is passed as the first argument to any Convex query
 * function run on the server.
 *
 * This differs from the {@link MutationCtx} because all of the services are
 * read-only.
 */
export type QueryCtx = GenericQueryCtx<DataModel>;

/**
 * A set of services for use within Convex mutation functions.
 *
 * The mutation context is passed as the first argument to any Convex mutation
 * function run on the server.
 */
export type MutationCtx = GenericMutationCtx<DataModel>;

/**
 * A set of services for use within Convex action functions.
 *
 * The action context is passed as the first argument to any Convex action
 * function run on the server.
 */
export type ActionCtx = GenericActionCtx<DataModel>;

/**
 * An interface to read from the database within Convex query functions.
 *
 * The two entry points are {@link DatabaseReader.get}, which fetches a single
 * document by its {@link Id}, or {@link DatabaseReader.query}, which starts
 * building a query.
 */
export type DatabaseReader = GenericDatabaseReader<DataModel>;

/**
 * An interface to read from and write to the database within Convex mutation
 * functions.
 *
 * Convex guarantees that all writes within a single mutation are
 * executed atomically, so you never have to worry about partial writes leaving
 * your data in an inconsistent state. See [the Convex Guide](https://docs.convex.dev/understanding/convex-fundamentals/functions#atomicity-and-optimistic-concurrency-control)
 * for the guarantees Convex provides your functions.
 */
export type DatabaseWriter = GenericDatabaseWriter<DataModel>;
