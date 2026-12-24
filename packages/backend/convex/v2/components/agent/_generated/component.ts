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
  fileId: string;
  filename?: string;
  mediaType: string;
  size?: number;
};

type DeltaArg = {
  end: number;
  parts: Array<any>;
  start: number;
  streamId: string;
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
          runStepHandle: string;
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
    persistence: {
      appendRecord: FunctionReference<
        "action",
        "internal",
        {
          data: ArrayBuffer;
          expected: string | null;
          idempotencyKey: string;
          threadId: string;
        },
        { cursor: string; ok: true } | { fenced: true; ok: false },
        Name
      >;
      loadState: FunctionReference<
        "action",
        "internal",
        { threadId: string },
        {
          checkpointData: ArrayBuffer | null;
          checkpointThrough: string | null;
          headCursor: string | null;
          records: Array<{ cursor: string; data: ArrayBuffer }>;
        },
        Name
      >;
      saveCheckpointData: FunctionReference<
        "action",
        "internal",
        { data: ArrayBuffer; threadId: string; through: string },
        null,
        Name
      >;
    };
    streams: {
      addDelta: FunctionReference<
        "mutation",
        "internal",
        DeltaArg & { fileRefs?: Array<{ fileId: string; url: string }> },
        boolean,
        Name
      >;
      create: FunctionReference<
        "mutation",
        "internal",
        {
          agentName?: string;
          format?: "TextStreamPart" | "UIMessageChunk";
          model?: string;
          order: number;
          provider?: string;
          providerOptions?: Record<string, Record<string, any>>;
          stepOrder: number;
          threadId: string;
          toolResultRows?: "perResult";
          userId?: string;
        },
        string,
        Name
      >;
      fail: FunctionReference<
        "mutation",
        "internal",
        { finalDelta?: DeltaArg; reason: string; streamId: string },
        boolean,
        Name
      >;
      finish: FunctionReference<
        "mutation",
        "internal",
        { finalDelta?: DeltaArg; streamId: string },
        null,
        Name
      >;
      heartbeat: FunctionReference<
        "mutation",
        "internal",
        { streamId: string },
        null,
        Name
      >;
      list: FunctionReference<
        "query",
        "internal",
        {
          startOrder?: number;
          statuses?: Array<"aborted" | "finished" | "streaming">;
          threadId: string;
        },
        Array<any>,
        Name
      >;
    };
    workflow: {
      finalize: FunctionReference<
        "mutation",
        "internal",
        {
          assistantMessageId: string;
          content: string;
          error?: string;
          status: "failed" | "success";
          threadId: string;
        },
        boolean,
        Name
      >;
      getTurnContext: FunctionReference<
        "query",
        "internal",
        {
          assistantMessageId: string;
          threadId: string;
          userMessageId?: string;
        },
        { promptContent?: any; stopped: boolean },
        Name
      >;
    };
  };
