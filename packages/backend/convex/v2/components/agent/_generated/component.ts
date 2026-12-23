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

export type ComponentApi<Name extends string | undefined = string | undefined> =
  {
    lib: {
      getMessages: FunctionReference<
        "query",
        "internal",
        { userId: string },
        Array<any>,
        Name
      >;
      sendMessage: FunctionReference<
        "mutation",
        "internal",
        { message?: string; userId: string },
        { steered: boolean; userMessageId: string },
        Name
      >;
      stopMessage: FunctionReference<
        "mutation",
        "internal",
        { userId: string },
        boolean,
        Name
      >;
    };
  };
