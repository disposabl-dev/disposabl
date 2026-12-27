import { platform } from 'one'
import { TextArea } from 'one/ui'
import { useCallback, useEffect, useRef, useState } from 'react'
import { uploadPendingAttachments, type PendingAttachment } from '../../lib/attachments'
import { hapticImpact, hapticSelection, revokePreviewUri } from '../../lib/native'
import { STARTER_IDEAS } from '../../lib/starters'
import type { PlatformKey } from '../../lib/types'
import { joinSpeech, useDictation } from '../../lib/useDictation'
import { cn } from '@disposabl/kit/client/ui/utils'
import { WorkspaceOfflineError } from '../../lib/workspaceData'
import { AttachTrigger } from '../chat/AttachTrigger'
import { DictationButton } from '../chat/DictationControls'
import { DisposablInlineLoader } from '../design/Brand'
import { Glyph } from '../design/Icons'
import { PLATFORM_LABELS, PlatformTargetsDropdown } from '../design/PlatformSelector'
import { ModalShell } from '../shared/ModalShell'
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
    <ModalShell
      open={newAppSheetOpen}
      onOpenChange={setNewAppSheetOpen}
      ariaLabel="New app"
      title="New app"
      closeLabel="Close"
      size="lg"
      scrollable
    >
      <div className="flex flex-col gap-3 rounded-2xl border border-ds-border bg-ds-surface p-4">
        {pendingFiles.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {pendingFiles.map((att) => (
              <div
                key={att.id}
                className={cn(
                  'relative inline-flex items-center gap-1.5 rounded-xl border border-ds-border bg-ds-surface-2',
                  att.kind === 'image' ? 'p-0' : 'px-2.5 py-1.5',
                )}
              >
                {att.kind === 'image' ? (
                  <img
                    src={att.uri}
                    alt={att.filename}
                    className="h-[50px] w-[50px] rounded-[11px] object-cover"
                  />
                ) : (
                  <>
                    <Glyph name="attach" size={14} />
                    <span className="max-w-[120px] min-w-0 truncate text-xs">{att.filename}</span>
                  </>
                )}
                <button
                  type="button"
                  className={cn(
                    'inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-black/72 p-0 text-white select-none transition-colors duration-[140ms] ease-ds active:opacity-80 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus',
                    att.kind === 'image' && 'absolute -top-[5px] -end-[5px]',
                  )}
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
          className="min-h-[120px] max-h-[220px] w-full resize-none border-0 bg-transparent p-0 font-sans text-[15px] leading-normal text-ds-ink caret-ds-ink box-border focus:outline-none"
        />

        <div className="flex items-center justify-between gap-2.5">
          <AttachTrigger
            count={pendingFiles.length}
            disabled={sending}
            onAdd={handleAddFiles}
            onError={(msg) => showToast(msg, 'error')}
          />
          <div className="flex items-center gap-2">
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
              className={cn(
                'inline-flex h-11 w-11 min-h-11 min-w-11 sm:h-[38px] sm:w-[38px] sm:min-h-[38px] sm:min-w-[38px] shrink-0 cursor-pointer items-center justify-center rounded-full border-0 p-0 font-sans select-none transition-colors duration-[140ms] ease-ds active:opacity-80 disabled:cursor-default disabled:opacity-40 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus',
                canSubmit
                  ? 'bg-ds-accent text-ds-accent-ink'
                  : 'bg-[light-dark(rgba(16,26,50,0.07),rgba(248,245,239,0.1))] text-ds-ink-muted',
              )}
              aria-label="Start building"
              disabled={!canSubmit}
              onClick={() => void handleCreate()}
            >
              {sending ? <DisposablInlineLoader /> : <Glyph name="send" size={15.5} />}
            </button>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {STARTER_IDEAS.map((idea) => (
          <button
            key={idea.id}
            type="button"
            className="inline-flex min-h-9 sm:min-h-8 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-lg border border-ds-border bg-ds-surface-2 px-3 font-sans text-xs font-medium text-ds-ink select-none transition-colors duration-[140ms] ease-ds hover:bg-ds-surface-3 active:opacity-80 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus"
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
    </ModalShell>
  )
}
