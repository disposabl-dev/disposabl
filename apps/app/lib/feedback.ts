// Feedback data: types, hand-built refs, and pure validation.
//
// Refs follow the S10/S5/S7 pattern (Symbol.for('functionName')): backend
// feedback functions do not exist yet, so nothing here calls them — the
// sheet validates locally and records a local report id (WIRING in
// components/feedback/FeedbackSheet.tsx).

import type { FunctionReference } from 'convex/server'

export type FeedbackKind = 'bug' | 'feedback'

export interface FeedbackAttachment {
  name: string
  uri: string
}

export const MAX_FEEDBACK_ATTACHMENTS = 5
export const MAX_FEEDBACK_DESCRIPTION_LENGTH = 16000

// --- Hand-built Convex refs -----------------------------------------------

function mutationRef<Args extends Record<string, unknown>, Return>(name: string) {
  return {
    [Symbol.for('functionName')]: name,
  } as unknown as FunctionReference<'mutation', 'public', Args, Return>
}

/** feedback:uploadUrl — signed upload URL for one attachment. */
export const uploadFeedbackUrlRef = mutationRef<{ filename: string }, string>(
  'feedback:uploadUrl',
)

/** feedback:submit — file a bug report / feedback entry. */
export const submitFeedbackRef = mutationRef<
  { kind: FeedbackKind; description: string; diagnosticsJson?: string },
  { reportId: string }
>('feedback:submit')

// --- Pure validation -------------------------------------------------------

/**
 * Validate a feedback submission. Returns an error string, or null when
 * valid. Mirrors Exact's sheet constraints: description required
 * (trimmed, ≤16000 chars) and at most 5 attachments.
 */
export function validateFeedback(input: {
  kind: FeedbackKind
  description: string
  attachments: readonly FeedbackAttachment[]
}): string | null {
  if (input.description.trim() === '') {
    return 'Please describe the issue or feedback.'
  }
  if (input.description.length > MAX_FEEDBACK_DESCRIPTION_LENGTH) {
    return 'Description is too long (max 16,000 characters).'
  }
  if (input.attachments.length > MAX_FEEDBACK_ATTACHMENTS) {
    return 'You can attach at most 5 files.'
  }
  return null
}
