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
import { DISPOSABL_SITE_URL } from "./feedbackRelay";
import { platform } from "./functions";

export const { uploadUrl, submit, process, get, markForwarded, recordFailure, signToken } =
  feedbackApi({
    CONVEX_SITE_URL: env.CONVEX_SITE_URL,
    DISPOSABL_SITE_URL,
  });

export const createUploadUrlForAgent = platform.internalMutation({
  platforms: true,
  description:
    "Get a one-time upload URL (max 10 MB) for attaching screenshots, logs, or files to a bug or feedback report.",
  args: { userId: v.id("users") },
  returns: uploadUrlResult,
  handler: (ctx): Promise<UploadUrlResult> => createUploadUrl(ctx),
});

export const report = platform.internalMutation({
  platforms: true,
  description:
    "Submit a bug report, product feedback, or [RFC] / [Proposal] with optional title, structured JSON context, deduplication fingerprint, and attachments. Reports are saved to the database first and forwarded to /api/feedback for triage and GitHub issue creation.",
  args: { userId: v.id("users"), ...feedbackArgs },
  returns: feedbackResult,
  handler: (ctx, { userId: _userId, ...args }): Promise<FeedbackResult> =>
    ctx.runMutation(api.feedback.submit, { ...args, source: args.source ?? "agent" }),
});
