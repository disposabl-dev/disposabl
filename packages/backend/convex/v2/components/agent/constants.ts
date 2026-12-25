export const DEFAULT_PAGINATION = { cursor: null, numItems: 5 };
export const DEFAULT_MEDIA_TYPE = "application/octet-stream";

export const PENDING_TEXT = "";
export const STOPPED_TEXT = "Stopped by user";
export const FAIL_TEXT = "Generation failed";

export const MAX_FILE_BYTES = 100 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 500 * 1024 * 1024;

export const STOP_RECENT_MESSAGES_LIMIT = 5;
export const QUEUED_MESSAGES_PAGE_SIZE = 16;
export const MAX_STEERING_MESSAGES = 10;
export const PENDING_MESSAGES_CLEANUP_LIMIT = 5;

export const WORKFLOW_STEP_RETRY = {
  maxAttempts: 3,
  initialBackoffMs: 1_000,
  base: 2,
};
export const WORKFLOW_CLEANUP_DELAY_MS = 24 * 60 * 60 * 1000;

export const EMPTY_STREAMS = {
  list: { kind: "list" as const, messages: [] },
  deltas: { kind: "deltas" as const, deltas: [] },
};
