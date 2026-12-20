import { platform, useWindowSize } from 'one'
import { SafeArea, Scroll, Sheet, TextArea } from 'one/ui'
import { useCallback, useEffect, useRef, useState } from 'react'
import { uploadPendingAttachments, type PendingAttachment } from '../../lib/attachments'
import { hapticImpact, hapticSelection, revokePreviewUri } from '../../lib/native'
import { STARTER_IDEAS } from '../../lib/starters'
import type { PlatformKey } from '../../lib/types'
import { joinSpeech, useDictation } from '../../lib/useDictation'
import { AttachTrigger } from '../chat/AttachTrigger'
import { DictationButton } from '../chat/DictationControls'
import { DisposablInlineLoader } from '../design/Brand'
import { Glyph, PlatformIcon } from '../design/Icons'
import { useWorkspace } from '../shell/WorkspaceContext'

const CORE_PLATFORMS: ReadonlyArray<{ key: PlatformKey; label: string }> = [
  { key: 'web', label: 'Web' },
  { key: 'ios', label: 'iOS' },
  { key: 'android', label: 'Android' },
  { key: 'macos', label: 'Mac' },
]

const EXTRA_PLATFORMS: ReadonlyArray<{ key: PlatformKey; label: string }> = [
  { key: 'mcp', label: 'MCP' },
  { key: 'api', label: 'API' },
  { key: 'cli', label: 'CLI' },
  { key: 'sdk', label: 'SDK' },
  { key: 'claude-plugin', label: 'Claude' },
  { key: 'codex-plugin', label: 'Codex' },
]

const PLATFORM_NAMES: Record<PlatformKey, string> = {
  web: 'Web',
  ios: 'iOS',
  android: 'Android',
  macos: 'Mac',
  mcp: 'MCP',
  api: 'API',
  cli: 'CLI',
  sdk: 'SDK',
  'claude-plugin': 'Claude',
  'codex-plugin': 'Codex',
}

export function NewAppSheet() {
  const {
    newAppSheetOpen,
    setNewAppSheetOpen,
    setActiveTab,
    isDemo,
    sendChatMessage,
    generateUploadUrl,
    showToast,
  } = useWorkspace()
  const { height: winHeight } = useWindowSize()
  const [prompt, setPrompt] = useState('')
  const [targets, setTargets] = useState<PlatformKey[]>(['web', 'ios', 'android'])
  const [showMorePlatforms, setShowMorePlatforms] = useState(false)
  const [pendingFiles, setPendingFiles] = useState<PendingAttachment[]>([])
  const pendingFilesRef = useRef<PendingAttachment[]>([])
  pendingFilesRef.current = pendingFiles
  const [sending, setSending] = useState(false)
  const voice = useDictation(setPrompt)

  useEffect(() => {
    return () => {
      for (const att of pendingFilesRef.current) revokePreviewUri(att.uri)
    }
  }, [])

  useEffect(() => {
    if (voice.error) {
      showToast(voice.error, 'error')
      voice.dismiss()
    }
  }, [voice.error, voice.dismiss, showToast])

  const handleAddFiles = useCallback((items: PendingAttachment[]) => {
    setPendingFiles((prev) => [...prev, ...items].slice(0, 5))
  }, [])

  if (!newAppSheetOpen) return null

  const toggleTarget = (key: PlatformKey) => {
    hapticSelection()
    setTargets((prev) =>
      prev.includes(key)
        ? prev.length > 1
          ? prev.filter((p) => p !== key)
          : prev
        : [...prev, key],
    )
  }

  const handleCreate = async () => {
    if (sending) return
    const clean = joinSpeech(prompt, voice.flush()).trim()
    if (!clean && !pendingFiles.length) return
    setSending(true)
    hapticImpact('medium')

    const platformList = targets.map((p) => PLATFORM_NAMES[p]).join(', ')
    const fullMessage = clean
      ? `${clean}\n\nPlatforms: ${platformList}`
      : `Platforms: ${platformList}`
    const filesToSend = pendingFiles

    try {
      const uploaded =
        filesToSend.length > 0 ? await uploadPendingAttachments(filesToSend, generateUploadUrl) : []
      // Clear ref before closing so unmount cleanup never revokes demo-mode attachment preview URIs.
      pendingFilesRef.current = []
      setPrompt('')
      setPendingFiles([])
      setNewAppSheetOpen(false)
      setActiveTab('chat')
      const result = await sendChatMessage(fullMessage, uploaded)
      if (!isDemo) {
        for (const att of filesToSend) revokePreviewUri(att.uri)
      }
      if (result?.steered) showToast('Queued — steering active build')
    } catch {
      showToast('Could not start build', 'error')
    } finally {
      setSending(false)
    }
  }

  const livePrompt = voice.phase === 'listening' ? joinSpeech(prompt, voice.transcript) : prompt
  const canSubmit = !sending && Boolean(livePrompt.trim() || pendingFiles.length)

  return (
    <Sheet.Root open onOpenChange={setNewAppSheetOpen} snapPoints={[0.9]}>
      <Sheet.Viewport>
        <Sheet.Backdrop className="ds-sheet-backdrop" />
        <Sheet.Popup
          aria-label="New app"
          className="ds-sheet-popup"
          style={
            platform === 'ios' && winHeight > 0
              ? { minHeight: Math.round(winHeight * 0.9) }
              : undefined
          }
        >
          <SafeArea.View
            edges={['left', 'right', 'bottom']}
            style={{
              flex: 1,
              minHeight: 0,
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            }}
          >
            <header className="ds-sheet-header">
              <Sheet.Close className="ds-btn ds-sheet-close" aria-label="Close">
                <Glyph name="close" size={18} />
              </Sheet.Close>
              <strong className="ds-sheet-title">New app</strong>
              <span style={{ width: 38 }} aria-hidden="true" />
            </header>

            <Scroll style={{ flex: 1, minHeight: 0 }} keyboardDismissMode="interactive">
              <div className="ds-new-app-body">
                <div className="ds-new-app-composer">
                  {pendingFiles.length > 0 ? (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                      {pendingFiles.map((att) => (
                        <div
                          key={att.id}
                          className={`ds-chat-pending-item${att.kind === 'image' ? ' is-img' : ''}`}
                        >
                          {att.kind === 'image' ? (
                            <img src={att.uri} alt={att.filename} className="ds-chat-pending-img" />
                          ) : (
                            <>
                              <Glyph name="attach" size={13} />
                              <span className="ds-truncate" style={{ fontSize: 12, maxWidth: 120 }}>
                                {att.filename}
                              </span>
                            </>
                          )}
                          <button
                            type="button"
                            className={`ds-btn ds-chat-pending-rm${att.kind === 'image' ? ' is-img' : ''}`}
                            aria-label={`Remove ${att.filename}`}
                            onClick={() => {
                              revokePreviewUri(att.uri)
                              setPendingFiles((p) => p.filter((x) => x.id !== att.id))
                            }}
                          >
                            <Glyph name="close" size={11} />
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : null}

                  <TextArea
                    aria-label="Describe your app"
                    placeholder={
                      voice.phase === 'listening'
                        ? 'Listening…'
                        : 'Describe what you want to build…'
                    }
                    value={livePrompt}
                    onValueChange={setPrompt}
                    className="ds-new-app-textarea"
                  />

                  <div className="ds-row-between">
                    <AttachTrigger
                      count={pendingFiles.length}
                      disabled={sending}
                      onAdd={handleAddFiles}
                      onError={(msg) => showToast(msg, 'error')}
                    />
                    <DictationButton
                      phase={voice.phase}
                      disabled={sending}
                      quietActive={canSubmit}
                      size={38}
                      onPress={() => void voice.toggle()}
                    />
                  </div>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7 }}>
                  {STARTER_IDEAS.map((idea) => (
                    <button
                      key={idea.id}
                      type="button"
                      className="ds-btn ds-secondary-pill ds-pill-sm"
                      onClick={() => {
                        hapticSelection()
                        setPrompt(idea.prompt)
                        setTargets(['web', 'ios', 'android'])
                      }}
                    >
                      <Glyph name={idea.icon} size={13} />
                      <span>{idea.label}</span>
                    </button>
                  ))}
                </div>

                <div className="ds-col" style={{ gap: 10 }}>
                  <div className="ds-row-between">
                    <span className="ds-eyebrow">Platforms</span>
                    <button
                      type="button"
                      className="ds-btn"
                      aria-expanded={showMorePlatforms}
                      onClick={() => {
                        hapticSelection()
                        setShowMorePlatforms((v) => !v)
                      }}
                      style={{
                        fontSize: 12.5,
                        fontWeight: 560,
                        color: 'var(--ds-ink-muted)',
                        minHeight: 32,
                        padding: '0 8px',
                      }}
                    >
                      <span>{showMorePlatforms ? 'Fewer' : 'Developer targets'}</span>
                    </button>
                  </div>

                  <div className="ds-new-app-pills" role="group" aria-label="Target platforms">
                    {CORE_PLATFORMS.map((p) => {
                      const active = targets.includes(p.key)
                      return (
                        <button
                          key={p.key}
                          type="button"
                          className={`ds-btn ds-plat-pill${active ? ' is-selected' : ''}`}
                          aria-pressed={active}
                          aria-label={p.label}
                          onClick={() => toggleTarget(p.key)}
                        >
                          <PlatformIcon platform={p.key} size={14} />
                          <span>{p.label}</span>
                        </button>
                      )
                    })}

                    {showMorePlatforms
                      ? EXTRA_PLATFORMS.map((p) => {
                          const active = targets.includes(p.key)
                          return (
                            <button
                              key={p.key}
                              type="button"
                              className={`ds-btn ds-plat-pill${active ? ' is-selected' : ''}`}
                              aria-pressed={active}
                              aria-label={p.label}
                              onClick={() => toggleTarget(p.key)}
                            >
                              <PlatformIcon platform={p.key} size={13.5} />
                              <span>{p.label}</span>
                            </button>
                          )
                        })
                      : null}
                  </div>
                </div>
              </div>
            </Scroll>

            <div className="ds-sheet-footer">
              <button
                type="button"
                className="ds-btn ds-coral-pill ds-sheet-cta"
                disabled={!canSubmit}
                onClick={() => void handleCreate()}
              >
                {sending ? (
                  <DisposablInlineLoader />
                ) : (
                  <>
                    <span>Start building</span>
                    <Glyph name="send" size={15} />
                  </>
                )}
              </button>
            </div>
          </SafeArea.View>
        </Sheet.Popup>
      </Sheet.Viewport>
    </Sheet.Root>
  )
}
