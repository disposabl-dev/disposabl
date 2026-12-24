import type { DeltaStreamer } from "@convex-dev/agent";
import type { FxEngineTurn, FxStopReason } from "libfx";
import type { StepUsage } from "./openRouter";

type AssistantPart =
  | { type: "reasoning"; text: string }
  | { type: "text"; text: string }
  | { type: "tool-call"; toolCallId: string; toolName: string; input: unknown };

type ToolResultRecord = {
  toolCallId: string;
  toolName: string;
  output: unknown;
  isError: boolean;
};

export function mapFinishReason(
  stopReason: FxStopReason,
): "stop" | "length" | "content-filter" | "tool-calls" | "other" | "interrupted" {
  switch (stopReason) {
    case "end_turn":
      return "stop";
    case "max_output_tokens":
      return "length";
    case "refused":
      return "content-filter";
    case "cancelled":
      return "interrupted";
    case "yielded":
    case "max_model_turns":
      return "other";
  }
}

export function formatAssistantContent(parts: AssistantPart[]): string | AssistantPart[] {
  if (parts.length === 0) return "";
  if (parts.length === 1 && parts[0].type === "text") return parts[0].text;
  return parts;
}

export function formatStepUsage(usage: StepUsage) {
  if (!usage.hasAny) return undefined;
  return {
    promptTokens: usage.promptTokens,
    completionTokens: usage.completionTokens,
    totalTokens: usage.promptTokens + usage.completionTokens,
    ...(usage.cachedInputTokens > 0 ? { cachedInputTokens: usage.cachedInputTokens } : {}),
    ...(usage.reasoningTokens > 0 ? { reasoningTokens: usage.reasoningTokens } : {}),
  };
}

type Event = FxEngineTurn extends AsyncIterable<infer T> ? T : never;
export function collectOutput(streamer: DeltaStreamer<import("ai").UIMessageChunk>, stepIndex: number) {
  const parts: AssistantPart[] = [];
  const toolResults: ToolResultRecord[] = [];

  let textSeq = 0;
  let reasoningSeq = 0;
  let textId: string | null = null;
  let reasoningId: string | null = null;
  let currentText = "";
  let currentReasoning = "";

  const flushReasoning = async () => {
    if (reasoningId) {
      await streamer.addParts([{ type: "reasoning-end", id: reasoningId }]);
      reasoningId = null;
    }
    if (currentReasoning) {
      parts.push({ type: "reasoning", text: currentReasoning });
      currentReasoning = "";
    }
  };

  const flushText = async () => {
    if (textId) {
      await streamer.addParts([{ type: "text-end", id: textId }]);
      textId = null;
    }
    if (currentText) {
      parts.push({ type: "text", text: currentText });
      currentText = "";
    }
  };

  return {
    parts,
    toolResults,
    async flush() {
      await flushReasoning();
      await flushText();
    },
    async push(ev: Event) {
      if (ev.type === "reasoning_delta") {
        await flushText();
        if (!reasoningId) {
          reasoningId = `reasoning-${stepIndex + 1}-${++reasoningSeq}`;
          await streamer.addParts([{ type: "reasoning-start", id: reasoningId }]);
        }
        currentReasoning += ev.delta;
        await streamer.addParts([{ type: "reasoning-delta", id: reasoningId, delta: ev.delta }]);
      } else if (ev.type === "text_delta") {
        await flushReasoning();
        if (!textId) {
          textId = `text-${stepIndex + 1}-${++textSeq}`;
          await streamer.addParts([{ type: "text-start", id: textId }]);
        }
        currentText += ev.delta;
        await streamer.addParts([{ type: "text-delta", id: textId, delta: ev.delta }]);
      } else if (ev.type === "tool_start") {
        await flushReasoning();
        await flushText();
        const input = ev.input ?? (ev.inputTruncated ? { preview: ev.inputPreview } : {});
        parts.push({ type: "tool-call", toolCallId: ev.id, toolName: ev.name, input });
        await streamer.addParts([
          { type: "tool-input-available", toolCallId: ev.id, toolName: ev.name, input },
        ]);
      } else if (ev.type === "tool_end") {
        let output: unknown = ev.content ?? "";
        if (typeof ev.content === "string") {
          try {
            output = JSON.parse(ev.content);
          } catch {
            /* keep string */
          }
        }
        toolResults.push({
          toolCallId: ev.id,
          toolName: ev.name,
          output,
          isError: ev.isError,
        });
        await streamer.addParts([
          ev.isError
            ? {
                type: "tool-output-error",
                toolCallId: ev.id,
                errorText: typeof output === "string" ? output : JSON.stringify(output),
              }
            : { type: "tool-output-available", toolCallId: ev.id, output },
        ]);
      }
    },
  };
}
