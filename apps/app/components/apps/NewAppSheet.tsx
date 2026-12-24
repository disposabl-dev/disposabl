import { ModalClose } from '@disposabl/legacy-ui/client/ui'
import { platform } from 'one'
import { Dialog, SafeArea, Scroll, TextArea } from 'one/ui'
import { useCallback, useEffect, useRef, useState } from 'react'
import { uploadPendingAttachments, type PendingAttachment } from '../../lib/attachments'
import { hapticImpact, hapticSelection, revokePreviewUri } from '../../lib/native'
import { STARTER_IDEAS } from '../../lib/starters'
import type { PlatformKey } from '../../lib/types'
import { joinSpeech, useDictation } from '../../lib/useDictation'
import { AttachTrigger } from '../chat/AttachTrigger'
import { DictationButton } from '../chat/DictationControls'
import { DisposablInlineLoader } from '../design/Brand'
import { Glyph } from '../design/Icons'
import { PLATFORM_LABELS, PlatformTargetsDropdown } from '../design/PlatformSelector'
import { WorkspaceOfflineError } from '../../lib/workspaceData'
import { useWorkspace } from '../shell/WorkspaceContext'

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
  const [prompt, setPrompt] = useState('')
  const [targets, setTargets] = useState<PlatformKey[]>(['web', 'ios', 'android'])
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

  const handleCreate = async () => {
    if (sending) return
    const clean = joinSpeech(prompt, voice.flush()).trim()
    if (!clean && !pendingFiles.length) return
    setSending(true)
    hapticImpact('medium')

    const platformList = targets.map((p) => PLATFORM_LABELS[p]).join(', ')
    const fullMessage = clean
      ? `${clean}\n\nPlatforms: ${platformList}`
      : `Platforms: ${platformList}`
    const filesToSend = pendingFiles

    try {
      const uploaded =
        filesToSend.length > 0 ? await uploadPendingAttachments(filesToSend, generateUploadUrl) : []
      const result = await sendChatMessage(fullMessage, uploaded)
      if (!isDemo) {
        for (const att of filesToSend) revokePreviewUri(att.uri)
      }
      pendingFilesRef.current = []
      setPrompt('')
      setPendingFiles([])
      setNewAppSheetOpen(false)
      setActiveTab('chat')
      if (result?.steered) showToast('Queued — steering active build')
    } catch (err) {
      showToast(
        err instanceof WorkspaceOfflineError ? err.message : 'Could not start build',
        'error',
      )
    } finally {
      setSending(false)
    }
  }

  const livePrompt = voice.phase === 'listening' ? joinSpeech(prompt, voice.transcript) : prompt
  const canSubmit = !sending && Boolean(livePrompt.trim() || pendingFiles.length)
  const isDesktop = platform === 'web' || platform === 'macos'

  return (
    <Dialog.Root open presentation="adaptive" onOpenChange={setNewAppSheetOpen}>
      <Dialog.Viewport>
        <Dialog.Backdrop className="ds-dialog-backdrop" />
        <Dialog.Popup
          aria-label="New app"
          className="ds-dialog-popup"
          style={{ width: 'min(540px, calc(100% - 32px))', padding: 0, gap: 0, overflow: 'hidden' }}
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
            <header className="ds-sheet-header" style={{ padding: '16px 20px 12px' }}>
              <Dialog.Title className="ds-modal-title">New app</Dialog.Title>
              <ModalClose onClose={() => setNewAppSheetOpen(false)} label="Close" />
            </header>

            <Scroll style={{ flex: 1, minHeight: 0 }} keyboardDismissMode="interactive">
              <div className="ds-new-app-body" style={{ padding: '4px 20px 16px' }}>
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
                              <Glyph name="attach" size={14} />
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
                            <Glyph name="close" size={12} />
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : null}

                  <TextArea
                    aria-label="Describe your app"
                    placeholder={
                      voice.phase === 'listening' ? 'Listening…' : 'Describe what you want to build'
                    }
                    value={livePrompt}
                    onValueChange={setPrompt}
                    onKeyDown={
                      isDesktop
                        ? (event) => {
                            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                              event.preventDefault()
                              void handleCreate()
                            }
                          }
                        : undefined
                    }
                    className="ds-new-app-textarea"
                  />

                  <div className="ds-row-between">
                    <AttachTrigger
                      count={pendingFiles.length}
                      disabled={sending}
                      onAdd={handleAddFiles}
                      onError={(msg) => showToast(msg, 'error')}
                    />
                    <div className="ds-row" style={{ gap: 8 }}>
                      <PlatformTargetsDropdown value={targets} onChange={setTargets} align="end" />
                      <DictationButton
                        phase={voice.phase}
                        disabled={sending}
                        quietActive={canSubmit}
                        size={38}
                        onPress={() => void voice.toggle()}
                      />
                      <button
                        type="button"
                        className={`ds-btn ds-chat-send-btn${canSubmit ? ' is-ready' : ''}`}
                        aria-label="Start building"
                        disabled={!canSubmit}
                        onClick={() => void handleCreate()}
                      >
                        {sending ? <DisposablInlineLoader /> : <Glyph name="send" size={15.5} />}
                      </button>
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {STARTER_IDEAS.map((idea) => (
                    <button
                      key={idea.id}
                      type="button"
                      className="ds-btn ds-secondary-pill ds-pill-sm"
                      onClick={() => {
                        hapticSelection()
                        setPrompt(idea.prompt)
                      }}
                    >
                      <Glyph name={idea.icon} size={14} />
                      <span>{idea.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            </Scroll>
          </SafeArea.View>
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Root>
  )
}
