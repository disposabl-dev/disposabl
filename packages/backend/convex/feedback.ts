import {
  createUploadUrl,
  feedbackApi,
  feedbackArgs,
  feedbackResult,
  uploadUrlResult,
  type FeedbackResult,
  type UploadUrlResult,
} from "@disposabl/kit/server/feedback";
import { v } from "convex/values";
import { api } from "./_generated/api";
import { env } from "./_generated/server";
import { DISPOSABL_SITE_URL } from "./deployments/feedback";
import { platform } from "./functions";

export const { uploadUrl, submit, process, get, markForwarded, recordFailure, signToken } = feedbackApi({
  CONVEX_SITE_URL: env.CONVEX_SITE_URL,
  DISPOSABL_SITE_URL,
});

export const createUploadUrlForAgent = platform.internalMutation({
  platforms: true,
  description: "Get a one-time upload URL for attaching a file to a bug or feedback report.",
  args: { userId: v.id("users") },
  returns: uploadUrlResult,
  handler: (ctx): Promise<UploadUrlResult> => createUploadUrl(ctx),
});

export const report = platform.internalMutation({
  platforms: true,
  description: "Submit a bug report or feedback with optional attachments.",
  args: { userId: v.id("users"), ...feedbackArgs },
  returns: feedbackResult,
  handler: (ctx, { userId: _userId, ...args }): Promise<FeedbackResult> =>
    ctx.runMutation(api.feedback.submit, { ...args, source: args.source ?? "agent" }),
});
