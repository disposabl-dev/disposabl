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

type Metadata = Record<string, any>;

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
          metadata?: Metadata;
          streams?: SyncStreamsReturnValue;
          threadId: string | null;
        },
        Name
      >;
      getStatus: FunctionReference<
        "query",
        "internal",
        { threadId?: string; userId: string },
        {
          activeOrder: number | null;
          isActive: boolean;
          metadata?: Metadata;
          status: "idle" | "running" | "stopping";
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
          metadata?: Metadata;
          runStepHandle: string;
          threadId?: string;
          userId: string;
        },
        {
          assistantMessageId: string;
          steered: boolean;
          threadId: string;
          userMessageId: string;
        },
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
      append: FunctionReference<
        "mutation",
        "internal",
        {
          data?: ArrayBuffer;
          expected: string | null;
          fileId?: string;
          idempotencyKey: string;
          metadata?: Metadata;
          threadId: string;
          userId: string;
        },
        | { cursor: string; ok: true; staleFileIds: Array<string> }
        | { fenced: true; ok: false; staleFileIds: Array<string> },
        Name
      >;
      load: FunctionReference<
        "query",
        "internal",
        { threadId: string },
        {
          checkpointFileId: string | null;
          checkpointThrough: string | null;
          headCursor: string | null;
          metadata?: Metadata;
          records: Array<{
            cursor: string;
            data: ArrayBuffer | null;
            fileId: string | null;
          }>;
        },
        Name
      >;
      saveCheckpoint: FunctionReference<
        "mutation",
        "internal",
        {
          fileId: string;
          metadata?: Metadata;
          threadId: string;
          through: string;
          userId: string;
        },
        { staleFileIds: Array<string> },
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
      commitStep: FunctionReference<
        "mutation",
        "internal",
        {
          activeOrder?: number;
          assistantMessageId: string;
          content: string | Array<any>;
          createNextPending?: boolean;
          error?: string;
          finishReason?:
            | "content-filter"
            | "error"
            | "interrupted"
            | "length"
            | "other"
            | "stop"
            | "tool-calls"
            | "unknown";
          model?: string;
          nextOrder?: number;
          order: number;
          provider?: string;
          status: "failed" | "success";
          threadId: string;
          toolResults?: Array<{
            isError?: boolean;
            output: any;
            toolCallId: string;
            toolName: string;
          }>;
          usage?: {
            cachedInputTokens?: number;
            completionTokens?: number;
            promptTokens?: number;
            reasoningTokens?: number;
            totalTokens?: number;
          };
          userId: string;
        },
        { committed: boolean; nextAssistantMessageId?: string },
        Name
      >;
      getTurnContext: FunctionReference<
        "query",
        "internal",
        {
          afterOrder?: number;
          assistantMessageId: string;
          threadId: string;
          userMessageId?: string;
        },
        {
          metadata?: Metadata;
          promptContent?: any;
          queuedUserMessages: Array<{ content: any; id: string; order: number }>;
          stopped: boolean;
        },
        Name
      >;
    };
  };
