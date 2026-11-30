import { vStreamArgs, vStreamUIMessagesReturnValue } from "@convex-dev/agent";
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { appRef } from "../apps/references";
import { provider } from "../connections/validators";

export const conversationArgs = { ...appRef.fields, threadId: v.optional(v.string()) };
export const sendArgs = { ...conversationArgs, prompt: v.string() };
export const sendResult = v.object({ threadId: v.string(), messageId: v.string(), assistantMessageId: v.string() });

export const sandboxPhase = v.union(v.literal("starting"), v.literal("restoring"), v.literal("preparing"));
export const messagesArgs = {
  ...conversationArgs, paginationOpts: paginationOptsValidator, streamArgs: vStreamArgs,
  includeWorkspace: v.optional(v.boolean()),
};
export const messagesResult = vStreamUIMessagesReturnValue.extend({
  workspace: v.optional(v.object({
    appSlug: v.optional(v.string()),
    active: v.optional(v.object({
      messageId: v.string(), assistantMessageId: v.string(),
      phase: v.union(sandboxPhase, v.literal("working"), v.literal("stopping"), v.literal("github"), v.literal("convex")),
    })),
  })),
});

export const abortArgs = { ...conversationArgs, messageId: v.string() };
export const turnArgs = { userId: v.id("users"), messageId: v.string() };
export const boatPrompt = v.object({ promptId: v.string(), conversationId: v.string() });
export const providerWait = v.object({ provider, expiresAt: v.number() });
export const activeTurn = v.object({
  threadId: v.string(),
  appSlug: v.optional(v.string()),
  messageId: v.string(),
  assistantMessageId: v.string(),
  streamId: v.string(),
  deadline: v.number(),
  tokenHash: v.optional(v.string()),
  prompt: v.optional(boatPrompt),
  waitingForConnection: v.optional(providerWait),
  sandboxPhase: v.optional(sandboxPhase),
  cursor: v.optional(v.string()),
  finishedAt: v.optional(v.number()),
  size: v.number(),
  parts: v.number(),
  cancelled: v.optional(v.boolean()),
});
export const abortResult = v.object({ accepted: v.boolean() });
