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
    machines: {
      pruneOldHistory: FunctionReference<
        "mutation",
        "internal",
        { before?: number },
        { deleted: number; more: boolean },
        Name
      >;
    };
    messages: {
      getActiveStreams: FunctionReference<
        "query",
        "internal",
        {
          streamArgs?:
            | { kind: "list"; startOrder?: number }
            | {
                cursors: Array<{ cursor: number; streamId: string }>;
                kind: "deltas";
              };
          threadId: string;
          userId: string;
        },
        | {
            kind: "list";
            messages: Array<{
              abortReason?: string;
              agentName?: string;
              format?: "UIMessageChunk" | "TextStreamPart";
              model?: string;
              order: number;
              provider?: string;
              providerOptions?: Record<string, Record<string, any>>;
              saved?: { status: "success" | "failed" };
              status: "streaming" | "finished" | "aborted";
              stepOrder: number;
              streamId: string;
              userId?: string;
            }>;
          }
        | {
            deltas: Array<{
              end: number;
              parts: Array<any>;
              start: number;
              streamId: string;
            }>;
            kind: "deltas";
          },
        Name
      >;
      getMessages: FunctionReference<
        "query",
        "internal",
        {
          paginationOpts?: {
            cursor: string | null;
            endCursor?: string | null;
            id?: number;
            maximumBytesRead?: number;
            maximumRowsRead?: number;
            numItems: number;
          };
          streamArgs?:
            | { kind: "list"; startOrder?: number }
            | {
                cursors: Array<{ cursor: number; streamId: string }>;
                kind: "deltas";
              };
          threadId?: string;
          userId: string;
        },
        {
          continueCursor: string;
          isDone: boolean;
          metadata?: Record<string, any>;
          page: Array<{
            _creationTime: number;
            agentName?: string;
            id: string;
            key: string;
            metadata?: any;
            order: number;
            parts: Array<any>;
            role: "system" | "user" | "assistant";
            status: "streaming" | "pending" | "success" | "failed";
            stepOrder: number;
            text: string;
            userId?: string;
          }>;
          pageStatus?: "SplitRecommended" | "SplitRequired" | null;
          splitCursor?: string | null;
          streams?:
            | {
                kind: "list";
                messages: Array<{
                  abortReason?: string;
                  agentName?: string;
                  format?: "UIMessageChunk" | "TextStreamPart";
                  model?: string;
                  order: number;
                  provider?: string;
                  providerOptions?: Record<string, Record<string, any>>;
                  saved?: { status: "success" | "failed" };
                  status: "streaming" | "finished" | "aborted";
                  stepOrder: number;
                  streamId: string;
                  userId?: string;
                }>;
              }
            | {
                deltas: Array<{
                  end: number;
                  parts: Array<any>;
                  start: number;
                  streamId: string;
                }>;
                kind: "deltas";
              };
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
          metadata?: Record<string, any>;
          status: "idle" | "running" | "stopping";
          threadId: string | null;
        },
        Name
      >;
      purgeUser: FunctionReference<
        "mutation",
        "internal",
        { userId: string },
        null,
        Name
      >;
      sendMessage: FunctionReference<
        "mutation",
        "internal",
        {
          attachments?: Array<{
            fileId: string;
            filename?: string;
            mediaType: string;
            size?: number;
          }>;
          message?: string;
          metadata?: Record<string, any>;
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
          idempotencyKey: string;
          storageId?: string;
          threadId: string;
        },
        { cursor: string; ok: true } | { fenced: true; ok: false },
        Name
      >;
      deleteUpload: FunctionReference<
        "mutation",
        "internal",
        { storageId: string },
        null,
        Name
      >;
      generateUploadUrl: FunctionReference<
        "mutation",
        "internal",
        {},
        string,
        Name
      >;
      load: FunctionReference<
        "query",
        "internal",
        { threadId: string },
        {
          checkpointThrough: string | null;
          checkpointUrl: string | null;
          records: Array<{
            cursor: string;
            data: ArrayBuffer | null;
            url: string | null;
          }>;
        },
        Name
      >;
      saveCheckpoint: FunctionReference<
        "mutation",
        "internal",
        { storageId: string; threadId: string; through: string },
        null,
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
          continuation?: { resume: boolean };
          error?: string;
          finishReason?:
            | "stop"
            | "length"
            | "content-filter"
            | "tool-calls"
            | "error"
            | "other"
            | "unknown"
            | "interrupted";
          model?: string;
          order: number;
          provider?: string;
          status: "success" | "failed";
          threadId: string;
          toolResults?: Array<{
            isError?: boolean;
            output: any;
            toolCallId: string;
            toolName: string;
          }>;
          usage?: {
            cacheWriteInputTokens?: number;
            cachedInputTokens?: number;
            completionTokens?: number;
            nonCachedInputTokens?: number;
            promptTokens?: number;
            raw?: Record<string, any>;
            reasoningTokens?: number;
            textOutputTokens?: number;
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
          includeStreams?: boolean;
          threadId: string;
          userMessageId?: string;
        },
        {
          metadata?: Record<string, any>;
          promptContent?: any;
          queuedUserMessages: Array<{
            content: string;
            id: string;
            order: number;
          }>;
          replay?: {
            assistantMessageId: string;
            order: number;
            resume: boolean;
          };
          stopped: boolean;
          streams?: {
            addDelta: string;
            create: string;
            fail: string;
            finish: string;
            heartbeat: string;
            list: string;
          };
        },
        Name
      >;
    };
  };
