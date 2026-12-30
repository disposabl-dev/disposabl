// A recovery boundary lives on the first successfully fenced append, so
// opening or abandoning a replacement engine never changes stored history.
const RESET = "restart:";
const RESET_ALL = "restart-all:";

export type JournalRecoveryMode = "none" | "tail" | "full";

export const journalWriteKey = (
  turnId: string,
  key: string,
  mode: JournalRecoveryMode | boolean,
) => {
  const prefix = mode === "full" ? RESET_ALL : mode === true || mode === "tail" ? RESET : "";
  return `${prefix}${turnId}:${key}`;
};

export function journalTail<T extends { idempotencyKey: string }>(rows: T[]): T[] {
  const start = rows.findLastIndex(
    (r) => r.idempotencyKey.startsWith(RESET) || r.idempotencyKey.startsWith(RESET_ALL),
  );
  return start < 0 ? rows : rows.slice(start);
}

export function journalDropsCheckpoint<T extends { idempotencyKey: string; seq: number }>(
  rows: T[],
  checkpointThrough: string | null,
): boolean {
  const tail = journalTail(rows);
  const first = tail[0];
  if (!first || !first.idempotencyKey.startsWith(RESET_ALL)) return false;
  if (!checkpointThrough) return true;
  const cpSeq = Number(checkpointThrough);
  return !Number.isFinite(cpSeq) || first.seq > cpSeq;
}
