// A recovery boundary lives on the first successfully fenced append, so
// opening or abandoning a replacement engine never changes stored history.
const RESET = "restart:";
export const journalWriteKey = (turnId: string, key: string, restart: boolean) =>
  `${restart ? RESET : ""}${turnId}:${key}`;

export function journalTail<T extends { idempotencyKey: string }>(rows: T[]): T[] {
  const start = rows.findLastIndex((r) => r.idempotencyKey.startsWith(RESET));
  return start < 0 ? rows : rows.slice(start);
}
