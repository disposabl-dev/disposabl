import {
  createUploadUrl, feedbackApi, feedbackArgs, feedbackProcessArgs, feedbackProcessResult,
  feedbackResult, processFeedback, submitFeedback, uploadUrlResult,
  type FeedbackResult, type UploadUrlResult,
} from "@disposabl/kit/server/feedback";
import { internalMutation } from "@disposabl/kit/server/lib/functions";
import { v } from "convex/values";
import { env, internalAction } from "./_generated/server";

export const { uploadUrl, submit } = feedbackApi();
export const process = internalAction({ args: feedbackProcessArgs, returns: feedbackProcessResult, handler: (ctx, args) => processFeedback(ctx, args, env) });
export const createUploadUrlForAgent = internalMutation({
  platforms: true,
  description: "Get a one-time upload URL for attaching a file to a bug or feedback report.",
  args: { userId: v.id("users") },
  returns: uploadUrlResult,
  handler: (ctx): Promise<UploadUrlResult> => createUploadUrl(ctx),
});
export const report = internalMutation({
  platforms: true,
  description: "Submit a bug report or feedback with optional attachments.",
  args: { userId: v.id("users"), ...feedbackArgs },
  returns: feedbackResult,
  handler: (ctx, { userId: _userId, ...args }): Promise<FeedbackResult> => submitFeedback(ctx, { ...args, source: args.source ?? "agent" }),
});
