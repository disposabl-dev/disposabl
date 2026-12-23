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
    events: {
      listRecent: FunctionReference<
        "query",
        "internal",
        { limit?: number; threadId: string },
        Array<{
          category: string;
          data?: any;
          durationMs?: number;
          event: string;
          id: string;
          ts: number;
        }>,
        Name
      >;
      logBatch: FunctionReference<
        "mutation",
        "internal",
        {
          events: Array<{
            category: string;
            data?: any;
            durationMs?: number;
            event: string;
            threadId: string;
            ts: number;
            userId: string;
          }>;
        },
        null,
        Name
      >;
    };
    lib: {
      appendStreamDelta: FunctionReference<
        "mutation",
        "internal",
        {
          order: number;
          parts: Array<any>;
          stepIndex: number;
          streamId: string;
          threadId: string;
        },
        { aborted: boolean; seq: number },
        Name
      >;
      bindWorkflow: FunctionReference<
        "mutation",
        "internal",
        { runSeq: number; threadId: string; workflowId: string },
        boolean,
        Name
      >;
      claimSteeredMessages: FunctionReference<
        "mutation",
        "internal",
        { afterOrder: number; runSeq: number; threadId: string },
        {
          activeOrder: number;
          halted: boolean;
          messages: Array<{
            attachments: Array<{
              fileId: string;
              filename: string;
              mediaType: string;
              size?: number;
            }>;
            id: string;
            order: number;
            text: string;
          }>;
        },
        Name
      >;
      closeStream: FunctionReference<
        "mutation",
        "internal",
        { status: "finished" | "aborted"; streamId: string },
        null,
        Name
      >;
      commitAssistantStep: FunctionReference<
        "mutation",
        "internal",
        {
          error?: string;
          model?: string;
          order: number;
          replaceText?: string;
          status?: "queued" | "streaming" | "completed" | "stopped" | "failed";
          textDelta?: string;
          threadId: string;
          toolSteps?: Array<{
            command: string;
            durationMs?: number;
            exitCode?: number;
            id: string;
            isError?: boolean;
            name: string;
            state: string;
          }>;
          usage?: {
            cachedInputTokens?: number;
            costUsd?: number;
            inputTokens?: number;
            outputTokens?: number;
          };
          verification?: {
            autoMerged?: boolean;
            confidence?: number;
            prUrl?: string;
            summary?: string;
            verdict: "PASS" | "REVISE";
          };
        },
        string,
        Name
      >;
      getActiveStreamMeta: FunctionReference<
        "query",
        "internal",
        { threadId: string; userId: string },
        Array<{
          lastSeq: number;
          order: number;
          status: string;
          stepIndex: number;
          streamId: string;
        }>,
        Name
      >;
      getMessage: FunctionReference<
        "query",
        "internal",
        { messageId: string },
        {
          attachments: Array<{
            fileId: string;
            filename: string;
            mediaType: string;
            size?: number;
          }>;
          id: string;
          order: number;
          role: "user" | "assistant";
          status: "queued" | "streaming" | "completed" | "stopped" | "failed";
          text: string;
          threadId: string;
        } | null,
        Name
      >;
      getStatus: FunctionReference<
        "query",
        "internal",
        { threadKey?: string; userId: string },
        {
          activeOrder: number | null;
          isActive: boolean;
          status: "idle" | "running" | "stopping";
          stoppedThroughOrder: number;
          threadId: string | null;
        },
        Name
      >;
      getStreamDeltas: FunctionReference<
        "query",
        "internal",
        {
          cursors: Array<{ afterSeq: number; streamId: string }>;
          threadId: string;
          userId: string;
        },
        Array<{ parts: Array<any>; seq: number; streamId: string }>,
        Name
      >;
      getThreadState: FunctionReference<
        "query",
        "internal",
        { threadId: string },
        {
          activeOrder?: number;
          activeRunSeq: number;
          activeWorkflowId?: string;
          lastTurnFinishedAt?: number;
          lastUserOrder: number;
          model?: string;
          status: "idle" | "running" | "stopping";
          stoppedThroughOrder: number;
          threadId: string;
          threadKey: string;
          userId: string;
        } | null,
        Name
      >;
      getUsage: FunctionReference<
        "query",
        "internal",
        {
          contextWindow: number;
          defaultModel: string;
          threadKey?: string;
          userId: string;
        },
        {
          cacheHitRate: number;
          contextWindow: number;
          lastCachedInputTokens: number;
          lastCostUsd: number;
          lastInputTokens: number;
          lastOutputTokens: number;
          model: string;
          totalCachedInputTokens: number;
          totalCostUsd: number;
          totalInputTokens: number;
          totalOutputTokens: number;
        },
        Name
      >;
      listMessages: FunctionReference<
        "query",
        "internal",
        {
          beforeOrder?: number;
          limit?: number;
          threadKey?: string;
          userId: string;
        },
        {
          activeOrder: number | null;
          hasMore: boolean;
          isActive: boolean;
          messages: Array<{
            attachments: Array<{
              fileId: string;
              filename: string;
              mediaType: string;
              size?: number;
            }>;
            completedAt?: number;
            createdAt: number;
            error?: string;
            id: string;
            model?: string;
            order: number;
            role: "user" | "assistant";
            status: "queued" | "streaming" | "completed" | "stopped" | "failed";
            text: string;
            toolSteps: Array<{
              command: string;
              durationMs?: number;
              exitCode?: number;
              id: string;
              isError?: boolean;
              name: string;
              state: string;
            }>;
            verification?: {
              autoMerged?: boolean;
              confidence?: number;
              prUrl?: string;
              summary?: string;
              verdict: "PASS" | "REVISE";
            };
            working: boolean;
          }>;
          status: "idle" | "running" | "stopping";
          threadId: string | null;
        },
        Name
      >;
      listThreads: FunctionReference<
        "query",
        "internal",
        { limit?: number; userId: string },
        Array<{
          status: "idle" | "running" | "stopping";
          threadId: string;
          threadKey: string;
          title?: string;
          updatedAt: number;
        }>,
        Name
      >;
      onWorkflowFinished: FunctionReference<
        "mutation",
        "internal",
        {
          errorMessage?: string;
          outcome: "success" | "canceled" | "failed";
          runSeq: number;
          threadId: string;
        },
        | { action: "ignored" }
        | {
            action: "handoff";
            nextOrder: number;
            nextPromptMessageId: string;
            nextRunSeq: number;
            threadId: string;
          }
        | { action: "idle"; finishedAt: number; threadId: string },
        Name
      >;
      openStream: FunctionReference<
        "mutation",
        "internal",
        {
          model?: string;
          order: number;
          stepIndex: number;
          streamId: string;
          threadId: string;
        },
        { aborted: boolean },
        Name
      >;
      postAssistantCard: FunctionReference<
        "mutation",
        "internal",
        { order: number; text: string; threadId: string },
        string,
        Name
      >;
      resetThread: FunctionReference<
        "mutation",
        "internal",
        { threadKey?: string; userId: string },
        { deleted: boolean; deletedStorageIds: Array<string> },
        Name
      >;
      sendMessage: FunctionReference<
        "mutation",
        "internal",
        {
          attachments?: Array<{
            fileId: string;
            filename: string;
            mediaType: string;
            size?: number;
          }>;
          model?: string;
          text?: string;
          threadKey?: string;
          userId: string;
        },
        {
          assistantMessageId?: string;
          order: number;
          runSeq: number;
          shouldStartWorkflow: boolean;
          steered: boolean;
          threadId: string;
          userMessageId: string;
        },
        Name
      >;
      stopMessage: FunctionReference<
        "mutation",
        "internal",
        { reason?: string; threadKey?: string; userId: string },
        {
          previousStatus?: "idle" | "running" | "stopping";
          stopped: boolean;
          stoppedThroughOrder: number;
          threadId?: string;
          workflowIdToCancel?: string;
        },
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
          userId: string;
        },
        | { cursor: string; ok: true; orphanStorageId?: string }
        | { fenced: true; ok: false; orphanStorageId?: string },
        Name
      >;
      load: FunctionReference<
        "query",
        "internal",
        { threadId: string },
        {
          checkpointStorageId: string | null;
          checkpointThrough: string | null;
          headCursor: string | null;
          records: Array<{
            cursor: string;
            data: ArrayBuffer | null;
            storageId: string | null;
          }>;
        },
        Name
      >;
      saveCheckpoint: FunctionReference<
        "mutation",
        "internal",
        {
          storageId: string;
          threadId: string;
          through: string;
          userId: string;
        },
        { deletedStorageIds: Array<string> },
        Name
      >;
    };
  };
