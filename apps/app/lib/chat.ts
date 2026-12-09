// Chat data shapes + hand-built Convex refs — PURE module (no `one`
// runtime import; type-only convex/server FunctionReference, so the test
// bundler can import it directly).
//
// Refs follow the S5/S10 pattern (Symbol.for('functionName')): the
// backend agent functions do not exist yet and no ConvexProvider is
// mounted, so nothing here calls them — ChatView renders over local state
// until the backend lands, then the marked wiring points in
// components/chat/ChatView.tsx swap the stubs for these refs:
// - sendChatRef  -> ChatSendReply (billing intercept or ok+threadId)
// - getWorkspaceRef -> initial page + live subscription (streamed replies)
// - loadOlderRef -> cursor pagination for "Load earlier"

import type { FunctionReference } from 'convex/server'

export type ChatRole = 'user' | 'assistant'

export interface ChatMedia {
  kind: 'image' | 'video' | 'file'
  label: string
  uri?: string
}

export interface ChatMessage {
  id: string
  role: ChatRole
  text: string
  createdAt: number
  media?: ChatMedia[]
  status?: 'sending' | 'sent' | 'working'
}

export type ChatSendReply =
  | { ok: true; threadId?: string }
  | { ok: false; billing?: 'prompt' | 'topup'; error?: string }

// --- Hand-built Convex refs -----------------------------------------------

function queryRef<Args extends Record<string, unknown>, Return>(name: string) {
  return {
    [Symbol.for('functionName')]: name,
  } as unknown as FunctionReference<'query', 'public', Args, Return>
}

function actionRef<Args extends Record<string, unknown>, Return>(name: string) {
  return {
    [Symbol.for('functionName')]: name,
  } as unknown as FunctionReference<'action', 'public', Args, Return>
}

/** Loose page shape returned by agent/index:getWorkspace (normalized at wiring). */
export interface WorkspacePage {
  messages?: ChatMessage[]
  threadId?: string
  nextCursor?: string | null
  isDone?: boolean
}

/** agent/index:getWorkspace — thread/app workspace page + live updates. */
export const getWorkspaceRef = queryRef<
  { slug?: string; threadId?: string; cursor?: string | null },
  WorkspacePage
>('agent/index:getWorkspace')

/** Load-earlier pagination is the same getWorkspace query with a cursor. */
export const loadOlderRef = getWorkspaceRef

/** agent/index:sendMessage — sends a prompt; billing kinds drive the onboarding intercept. */
export const sendChatRef = actionRef<
  { slug?: string; threadId?: string; prompt: string; uploadIds?: string[] },
  ChatSendReply
>('agent/index:sendMessage')

// --- Pure helpers -----------------------------------------------------------

/** Exact composer maxlength. */
export const MAX_DRAFT_CHARS = 32000

/** '9:41 AM' style clock time; '' for non-finite/invalid timestamps. */
export function formatClockTime(ts: number): string {
  if (!Number.isFinite(ts)) return ''
  const date = new Date(ts)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

/** Sendable = not busy, non-blank after trim, within the Exact maxlength. */
export function isSendable(draft: string, busy: boolean): boolean {
  if (busy) return false
  if (draft.trim() === '') return false
  return draft.length <= MAX_DRAFT_CHARS
}
