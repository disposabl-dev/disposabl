import { describe, expect, test } from 'bun:test'
import {
  EMPTY_CHAT_DATA,
  EMPTY_CONNECTIONS,
  WorkspaceOfflineError,
  createOfflineWorkspaceActions,
} from '../apps/app/lib/workspaceData'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

describe('offline and default workspace safety', () => {
  test('starts with empty chat and disconnected connections', () => {
    expect(EMPTY_CHAT_DATA.messages).toEqual([])
    expect(EMPTY_CHAT_DATA.hasMoreMessages).toBe(false)
    expect(EMPTY_CHAT_DATA.chatLoading).toBe(false)
    expect(EMPTY_CONNECTIONS).toEqual({
      github: null,
      convex: null,
      googleCloud: null,
      apple: false,
      play: false,
      appleAuth: false,
      googleAuth: false,
      apns: false,
    })
  })

  test('sendChatMessage triggers login callback and throws instead of queuing fake reply', async () => {
    let loginOpened = false
    const actions = createOfflineWorkspaceActions({
      reason: 'unauthenticated',
      onRequireLogin: () => {
        loginOpened = true
      },
    })

    await expect(actions.sendChatMessage('Build a timer')).rejects.toThrow(WorkspaceOfflineError)
    expect(loginOpened).toBe(true)
  })

  test('offline mode throws honest error without invoking login callback', async () => {
    let loginOpened = false
    const actions = createOfflineWorkspaceActions({
      reason: 'offline',
      onRequireLogin: () => {
        loginOpened = true
      },
    })

    await expect(actions.sendChatMessage('Build a timer')).rejects.toMatchObject({
      reason: 'offline',
      message: 'Connect to Disposabl to send messages.',
    })
    expect(loginOpened).toBe(false)
  })

  test('workspace never seeds dummy messages/apps or silent ConvexFallbackBoundary', () => {
    const workspaceDataSrc = readFileSync(
      resolve(import.meta.dir, '../apps/app/lib/workspaceData.ts'),
      'utf8',
    )
    const workspaceContextSrc = readFileSync(
      resolve(import.meta.dir, '../apps/app/components/shell/WorkspaceContext.tsx'),
      'utf8',
    )

    expect(workspaceDataSrc).not.toContain('Got it — queued')
    expect(workspaceDataSrc).not.toContain('SAMPLE_MESSAGES')
    expect(workspaceDataSrc).not.toContain('SAMPLE_PREVIEWS')
    expect(workspaceContextSrc).not.toContain('ConvexFallbackBoundary')
    expect(workspaceContextSrc).toContain('WorkspaceErrorBoundary')
    expect(workspaceContextSrc).toContain('props.signedIn')
    expect(workspaceContextSrc).not.toContain('aria-label="Loading workspace"')

    const nativeAuthSrc = readFileSync(
      resolve(import.meta.dir, '../apps/app/components/shell/NativeHomeShell.tsx'),
      'utf8',
    )
    expect(nativeAuthSrc).toContain('if (loading) return')
    expect(nativeAuthSrc).toContain('[signedIn, loading, open, closingForAuth]')

    const newAppSheetSrc = readFileSync(
      resolve(import.meta.dir, '../apps/app/components/apps/NewAppSheet.tsx'),
      'utf8',
    )
    const sendIdx = newAppSheetSrc.indexOf('await sendChatMessage(fullMessage, uploaded)')
    const closeIdx = newAppSheetSrc.indexOf('setNewAppSheetOpen(false)')
    expect(sendIdx).toBeGreaterThan(-1)
    expect(closeIdx).toBeGreaterThan(sendIdx)
  })
})
