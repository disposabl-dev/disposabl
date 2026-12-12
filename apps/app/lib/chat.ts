import type { FunctionReference, PaginationOptions, PaginationResult } from 'convex/server'
import type { StreamArgs, SyncStreamsReturnValue } from '@convex-dev/agent'
import type { UIMessage } from '@convex-dev/agent/react'

// Function references are built by hand (see the note in lib/auth.ts):
// importing the backend's generated API breaks native bundling, so the
// client references `packages/backend/convex/...` functions by name.
// The backend half mirrors sandboxer's (vivek-yast/sandboxer convex/),
// so these names and shapes come straight from it.

function mutationRef<Args extends Record<string, unknown>, Return>(name: string) {
  return {
    [Symbol.for('functionName')]: name,
  } as unknown as FunctionReference<'mutation', 'public', Args, Return>
}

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

/**
 * threads/index:listMessages — paginated UI messages plus live stream
 * deltas. This is the exact shape `useUIMessages(..., { stream: true })`
 * consumes; the hook is plain React + Convex queries, so unlike the DOM
 * widgets around it in sandboxer it runs unchanged on native.
 */
// Typed to match the backend return validator (vStreamUIMessagesReturnValue):
// `streams` is required, which is what lets useUIMessages accept stream: true.
export const listMessagesRef = {
  [Symbol.for('functionName')]: 'threads/index:listMessages',
} as unknown as FunctionReference<
  'query',
  'public',
  { threadId: string; paginationOpts: PaginationOptions; streamArgs?: StreamArgs },
  PaginationResult<UIMessage> & { streams: SyncStreamsReturnValue }
>

export type SendMessageResult = {
  threadId: string
  messageId: string
  order: number
}

/** threads/index:sendMessage — creates the thread on first send (no threadId). */
export const sendMessageRef = mutationRef<
  {
    appId?: string
    threadId?: string
    prompt: string
    files?: { fileId: string }[]
  },
  SendMessageResult
>('threads/index:sendMessage')

/** files:generateUploadUrl — signed URL for POSTing attachment bytes. */
export const generateUploadUrlRef = mutationRef<Record<string, never>, string>(
  'files:generateUploadUrl',
)

/** files:registerUpload — validates the uploaded blob and stores it with the agent component. */
export const registerUploadRef = actionRef<
  { storageId: string; filename: string },
  { fileId: string; url: string; mediaType: string }
>('files:registerUpload')

/** threads/index:stopMessage — abort the stream for the user message at `order`. */
export const stopMessageRef = mutationRef<{ threadId: string; order: number }, boolean>(
  'threads/index:stopMessage',
)

/** One thread row as returned by the agent component (threads table). */
export type ThreadSummary = {
  _id: string
  _creationTime: number
  title?: string
  status: 'active' | 'archived'
  summary?: string
  userId?: string
}

/** threads/index:listThreads — the signed-in user's unlinked threads, newest first. */
export const listThreadsRef = queryRef<
  { paginationOpts: { numItems: number; cursor: string | null } },
  {
    page: ThreadSummary[]
    isDone: boolean
    continueCursor: string
  }
>('threads/index:listThreads')

/** threads/index:getThread — one thread (owner only). */
export const getThreadRef = queryRef<{ threadId: string }, ThreadSummary>('threads/index:getThread')

export const appThreadRef = queryRef<{ appId: string }, string | null>('threads/index:appThread')
export const threadAppRef = queryRef<{ threadId: string }, string | null>('threads/index:threadApp')
