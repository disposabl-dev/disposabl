/* eslint-disable */
/**
 * Generated `ComponentApi` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type { FunctionReference } from "convex/server";

/**
 * A utility for referencing a Convex component's exposed API.
 *
 * Useful when expecting a parameter like `components.myComponent`.
 * Usage:
 * ```ts
 * async function myFunction(ctx: QueryCtx, component: ComponentApi) {
 *   return ctx.runQuery(component.someFile.someQuery, { ...args });
 * }
 * ```
 */
export type ComponentApi<Name extends string | undefined = string | undefined> =
  {
    cleanup: {
      deleteUserFiles: FunctionReference<
        "mutation",
        "internal",
        { cursor?: string; userId: string },
        null,
        Name
      >;
    };
    lib: {
      completeUpload: FunctionReference<
        "action",
        "internal",
        { fileId: string; storageId?: string; userId: string },
        string,
        Name
      >;
      generateUploadUrl: FunctionReference<
        "mutation",
        "internal",
        { contentType?: string; userId: string },
        {
          contentType: string;
          fileId: string;
          method: "PUT" | "POST";
          url: string;
        },
        Name
      >;
      getFile: FunctionReference<
        "mutation",
        "internal",
        { fileId: string; userId: string },
        string,
        Name
      >;
    };
  };
