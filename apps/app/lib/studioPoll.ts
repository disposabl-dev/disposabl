export const STUDIO_ATTACH_POLL_MS = 4_500
export const STUDIO_PASSIVE_POLL_MS = 30_000
export const MAX_IDLE_ATTACH_ATTEMPTS = 6

export type StudioPollInput = {
  running: boolean
  boardReady: boolean
  studioUrl: string | null
  chatActive: boolean
  studioPreviewOpen: boolean
  idleAttachAttempts: number
}

export type StudioPollPlan = {
  intervalMs: number | null
  attach: boolean
}

/**
 * Decides the next background polling interval and whether to run an in-box
 * Canvas attach or a passive control-plane metadata check.
 *
 * Invariants:
 * - Retries unfinished attachment (`!boardReady || !studioUrl`) while preview is
 *   open, even if `boardStarting` momentarily flips false after a transient failure.
 * - Bounds consecutive idle (`!chatActive`) attach retries to `MAX_IDLE_ATTACH_ATTEMPTS`
 *   so broken/empty workspaces never defeat Cubicle `pauseOnIdleSeconds` auto-pause.
 * - Falls back to passive-only 30s metadata polling once attached or capped.
 */
export function computeStudioPollPlan(input: StudioPollInput): StudioPollPlan {
  const unfinishedAttach =
    input.studioPreviewOpen && input.running && (!input.boardReady || !input.studioUrl)
  if (
    unfinishedAttach &&
    (input.chatActive || input.idleAttachAttempts < MAX_IDLE_ATTACH_ATTEMPTS)
  ) {
    return { intervalMs: STUDIO_ATTACH_POLL_MS, attach: true }
  }
  if (input.chatActive && !input.running) {
    return { intervalMs: STUDIO_ATTACH_POLL_MS, attach: false }
  }
  if (input.chatActive || input.running) {
    return { intervalMs: STUDIO_PASSIVE_POLL_MS, attach: false }
  }
  return { intervalMs: null, attach: false }
}
