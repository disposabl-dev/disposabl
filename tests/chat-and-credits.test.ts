import { describe, expect, test } from 'bun:test'
import { computeElapsedSeconds, type ChatMessageItem } from '../apps/app/lib/types'
import { applyStreamParts, mergeLiveChatMessages } from '../apps/app/lib/workspaceData'

describe('chat multi-step handoff continuity', () => {
  test('preserves persisted steps, text, identity, and start timestamp across step handoffs', () => {
    const turnStart = 1_798_361_522_485
    const persisted: ChatMessageItem[] = [
      {
        id: 'user-1',
        key: 'thread-1-0',
        order: 1,
        role: 'user',
        status: 'success',
        text: 'Create a multiplayer tic tac toe game.',
        createdAt: turnStart,
        working: false,
        attachments: [],
        toolSteps: [],
      },
      {
        id: 'assistant-step-1',
        key: 'thread-1-1',
        order: 1,
        role: 'assistant',
        status: 'pending',
        text: 'Exploring the workspace.',
        createdAt: turnStart,
        working: true,
        attachments: [],
        toolSteps: [
          { id: 'call_1', name: 'bash', command: 'ls -la', state: 'output-available', exitCode: 0 },
          {
            id: 'call_2',
            name: 'bash',
            command: 'bun run check',
            state: 'output-available',
            exitCode: 0,
          },
        ],
      },
    ]

    const step2Stream: ChatMessageItem[] = [
      {
        id: 'stream-step-2',
        key: 'thread-1-2',
        order: 1,
        role: 'assistant',
        status: 'streaming',
        text: 'Writing the backend.',
        createdAt: turnStart + 275_000,
        working: true,
        attachments: [],
        toolSteps: [{ id: 'call_3', name: 'bash', command: 'cat schema.ts', state: 'input-available' }],
      },
    ]

    const merged = mergeLiveChatMessages(persisted, step2Stream)
    expect(merged).toHaveLength(2)

    const assistant = merged[1]!
    // Stable id, key, and createdAt prevent React from unmounting the row or resetting ActiveBuildDivider.
    expect(assistant.id).toBe('assistant-step-1')
    expect(assistant.key).toBe('thread-1-1')
    expect(assistant.createdAt).toBe(turnStart)
    expect(assistant.working).toBe(true)
    expect(assistant.toolSteps).toHaveLength(3)
    expect(assistant.toolSteps.map((s) => s.id)).toEqual(['call_1', 'call_2', 'call_3'])
    expect(assistant.text).toBe('Exploring the workspace.\n\nWriting the backend.')
  })

  test('deduplicates overlapping toolCallIds and text during commit/stream overlap', () => {
    const persisted: ChatMessageItem[] = [
      {
        id: 'assistant-1',
        key: 'thread-1-1',
        order: 1,
        role: 'assistant',
        status: 'pending',
        text: 'Checked files.',
        createdAt: 1000,
        working: true,
        attachments: [],
        toolSteps: [{ id: 'call_1', name: 'bash', command: 'ls', state: 'input-available' }],
      },
    ]

    const stream: ChatMessageItem[] = [
      {
        id: 'stream-1',
        key: 'thread-1-1',
        order: 1,
        role: 'assistant',
        status: 'streaming',
        text: 'Checked files.',
        createdAt: 2000,
        working: true,
        attachments: [],
        toolSteps: [
          { id: 'call_1', name: 'bash', command: 'ls', state: 'output-available', exitCode: 0 },
        ],
      },
    ]

    const merged = mergeLiveChatMessages(persisted, stream)
    expect(merged[0]!.toolSteps).toEqual([
      { id: 'call_1', name: 'bash', command: 'ls', state: 'output-available', exitCode: 0 },
    ])
    expect(merged[0]!.text).toBe('Checked files.')
  })

  test('preserves persisted tool name and command when resumed stream only emits tool_end', () => {
    const persisted: ChatMessageItem[] = [
      {
        id: 'assistant-1',
        key: 'thread-1-1',
        order: 1,
        role: 'assistant',
        status: 'pending',
        text: '',
        createdAt: 1000,
        working: true,
        attachments: [],
        toolSteps: [
          {
            id: 'call_resumed',
            name: 'bash',
            command: 'bun run check',
            state: 'input-available',
          },
        ],
      },
    ]

    const resumedOutputOnly: ChatMessageItem[] = [
      {
        id: 'stream-2',
        key: 'thread-1-2',
        order: 1,
        role: 'assistant',
        status: 'streaming',
        text: '',
        createdAt: 2000,
        working: true,
        attachments: [],
        toolSteps: [
          {
            id: 'call_resumed',
            name: 'tool',
            command: '',
            state: 'output-error',
            exitCode: 1,
          },
        ],
      },
    ]

    const merged = mergeLiveChatMessages(persisted, resumedOutputOnly)
    expect(merged[0]!.toolSteps).toEqual([
      {
        id: 'call_resumed',
        name: 'bash',
        command: 'bun run check',
        state: 'output-error',
        exitCode: 1,
      },
    ])
  })

  test('matches exact key before falling back to the last same-order assistant row', () => {
    const persisted: ChatMessageItem[] = [
      {
        id: 'assistant-failed',
        key: 'thread-1-1',
        order: 1,
        role: 'assistant',
        status: 'failed',
        text: 'First attempt failed.',
        createdAt: 1000,
        working: false,
        attachments: [],
        toolSteps: [],
      },
      {
        id: 'assistant-retry',
        key: 'thread-1-2',
        order: 1,
        role: 'assistant',
        status: 'pending',
        text: 'Retrying.',
        createdAt: 2000,
        working: true,
        attachments: [],
        toolSteps: [{ id: 'call_1', name: 'bash', command: 'ls', state: 'output-available', exitCode: 0 }],
      },
    ]

    const exactKeyStream: ChatMessageItem[] = [
      {
        id: 'stream-exact',
        key: 'thread-1-2',
        order: 1,
        role: 'assistant',
        status: 'streaming',
        text: 'Still retrying.',
        createdAt: 2500,
        working: true,
        attachments: [],
        toolSteps: [],
      },
    ]
    const mergedExact = mergeLiveChatMessages(persisted, exactKeyStream)
    expect(mergedExact[0]!.text).toBe('First attempt failed.')
    expect(mergedExact[0]!.working).toBe(false)
    expect(mergedExact[1]!.text).toBe('Retrying.\n\nStill retrying.')
    expect(mergedExact[1]!.working).toBe(true)

    const nextStepStream: ChatMessageItem[] = [
      {
        id: 'stream-next',
        key: 'thread-1-3',
        order: 1,
        role: 'assistant',
        status: 'streaming',
        text: 'Continuing step 3.',
        createdAt: 3000,
        working: true,
        attachments: [],
        toolSteps: [{ id: 'call_2', name: 'bash', command: 'bun test', state: 'input-available' }],
      },
    ]
    const mergedFallback = mergeLiveChatMessages(persisted, nextStepStream)
    expect(mergedFallback[0]!.text).toBe('First attempt failed.')
    expect(mergedFallback[0]!.toolSteps).toEqual([])
    expect(mergedFallback[1]!.text).toBe('Retrying.\n\nContinuing step 3.')
    expect(mergedFallback[1]!.toolSteps.map((s) => s.id)).toEqual(['call_1', 'call_2'])
  })

  test('applyStreamParts tracks toolCallId and settles tool-output-error steps', () => {
    const acc = {
      streamId: 's1',
      order: 1,
      stepOrder: 2,
      cursor: 0,
      createdAt: 1000,
      text: '',
      tools: new Map(),
    }
    applyStreamParts(acc, [
      { type: 'tool-input-available', toolCallId: 'call_err', toolName: 'bash', input: { command: 'false' } },
      { type: 'tool-output-error', toolCallId: 'call_err', errorText: 'Command failed' },
      { type: 'text-delta', delta: 'Retrying.' },
    ])

    expect(acc.text).toBe('Retrying.')
    expect(acc.tools.get('call_err')).toEqual({
      id: 'call_err',
      name: 'bash',
      command: 'false',
      state: 'output-error',
      exitCode: 1,
    })
  })

  test('computeElapsedSeconds stays anchored to turn start time across handoffs and reloads', () => {
    const start = 1_798_361_522_000
    expect(computeElapsedSeconds(start, start + 275_400)).toBe(275)
    expect(computeElapsedSeconds(start, start)).toBe(1)
    expect(computeElapsedSeconds(start, start - 5000)).toBe(1)
    expect(computeElapsedSeconds(Number.NaN, start)).toBe(1)
  })
})
