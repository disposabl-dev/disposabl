import type {
  FunctionReference,
  PaginationOptions,
  PaginationResult,
} from 'convex/server'
import type { StreamArgs, SyncStreamsReturnValue } from '@convex-dev/agent'
import type { UIMessage } from '@convex-dev/agent/react'

// Function references are built by hand (see the note in lib/auth.ts):
// importing the backend's generated API breaks native bundling, so the
// client references `packages/backend/convex/...` functions by name.
// The backend half is byte-identical to sandboxer's (vivek-yast/sandboxer
// convex/threads), so these names and shapes come straight from it.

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
  steered: boolean
}

/** threads/index:sendMessage — creates the thread on first send (no threadId). */
export const sendMessageRef = mutationRef<
  {
    threadId?: string
    prompt: string
    files?: { fileId: string }[]
  },
  SendMessageResult
>('threads/index:sendMessage')

/** threads/index:stopMessage — abort the stream for the user message at `order`. */
export const stopMessageRef = mutationRef<{ threadId: string; order: number }, boolean>(
  'threads/index:stopMessage',
)

/** threads/index:listThreads — the signed-in user's threads, newest first. */
export const listThreadsRef = queryRef<
  { paginationOpts: { numItems: number; cursor: string | null } },
  {
    page: { _id: string; title?: string; _creationTime: number }[]
    isDone: boolean
    continueCursor: string
  }
>('threads/index:listThreads')

/** threads/index:getThread — one thread's metadata (owner only). */
export const getThreadRef = queryRef<
  { threadId: string },
  { _id: string; title?: string; _creationTime: number }
>('threads/index:getThread')
