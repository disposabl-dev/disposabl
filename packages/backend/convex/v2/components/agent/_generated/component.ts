/* eslint-disable */
/**
 * Generated `ComponentApi` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type { StreamArgs, SyncStreamsReturnValue, UIMessage } from "@convex-dev/agent";
import type {
  FunctionReference,
  PaginationOptions,
  PaginationResult,
} from "convex/server";

type AttachmentArg = {
  fileId?: string;
  filename?: string;
  mediaType: string;
  size?: number;
  url?: string;
};

export type ComponentApi<Name extends string | undefined = string | undefined> =
  {
    messages: {
      getMessages: FunctionReference<
        "query",
        "internal",
        {
          paginationOpts?: PaginationOptions;
          streamArgs?: StreamArgs;
          threadId?: string;
          userId: string;
        },
        PaginationResult<UIMessage> & {
          streams?: SyncStreamsReturnValue;
          threadId: string | null;
        },
        Name
      >;
      sendMessage: FunctionReference<
        "mutation",
        "internal",
        {
          attachments?: Array<AttachmentArg>;
          message?: string;
          threadId?: string;
          userId: string;
        },
        { assistantMessageId: string; threadId: string; userMessageId: string },
        Name
      >;
      stopMessage: FunctionReference<
        "mutation",
        "internal",
        { threadId?: string; userId: string },
        boolean,
        Name
      >;
    };
  };
