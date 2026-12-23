import type { Infer } from "convex/values";
import type { messageStatus, threadStatus } from "./schema";

export type ThreadStatus = Infer<typeof threadStatus>;
export type MessageStatus = Infer<typeof messageStatus>;
export type WorkflowOutcome = "success" | "canceled" | "failed";

export const DEFAULT_THREAD_KEY = "default";
export const STOPPED_REASON = "Stopped by user";
export const FAILED_REASON = "Generation failed";

export function normalizeThreadKey(raw?: string): string {
  const trimmed = raw?.trim();
  return trimmed && trimmed.length > 0 ? trimmed.slice(0, 128) : DEFAULT_THREAD_KEY;
}

export function isOrderHalted(order: number, stoppedThroughOrder: number): boolean {
  return order <= stoppedThroughOrder;
}

export function computeStopBoundary(input: {
  stoppedThroughOrder: number;
  lastUserOrder: number;
  activeOrder?: number;
}): number {
  return Math.max(
    input.stoppedThroughOrder,
    input.lastUserOrder,
    input.activeOrder ?? -1,
  );
}

export function resolveTerminalAssistantStatus(input: {
  outcome: WorkflowOutcome;
  activeOrder: number;
  stoppedThroughOrder: number;
  threadStatus: ThreadStatus;
  errorMessage?: string;
}): { status: "completed" | "stopped" | "failed"; error?: string } {
  const wasStopped =
    input.outcome === "canceled" ||
    input.threadStatus === "stopping" ||
    isOrderHalted(input.activeOrder, input.stoppedThroughOrder);
  if (wasStopped) {
    return { status: "stopped", error: STOPPED_REASON };
  }
  if (input.outcome === "failed") {
    return { status: "failed", error: input.errorMessage?.trim() || FAILED_REASON };
  }
  return { status: "completed" };
}

export function inferAttachmentKind(
  mediaType = "",
  filename = "",
): "image" | "video" | "file" {
  const mime = mediaType.toLowerCase();
  if (mime.startsWith("image/") || /\.(png|jpe?g|webp|gif|avif|heic)$/i.test(filename)) {
    return "image";
  }
  if (mime.startsWith("video/") || /\.(mp4|mov|webm|m4v)$/i.test(filename)) {
    return "video";
  }
  return "file";
}

export function summarizeToolCommand(input: unknown): string {
  const rec = input && typeof input === "object" ? (input as Record<string, unknown>) : null;
  const candidate = rec
    ? rec.command ??
      rec.cmd ??
      rec.script ??
      rec.path ??
      rec.query ??
      rec.task ??
      rec.brief ??
      rec.summary ??
      rec.name ??
      ""
    : "";
  return typeof candidate === "string" ? candidate.trim().slice(0, 120) : "";
}
