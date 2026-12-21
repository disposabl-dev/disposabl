import { ModalClose } from '@disposabl/kit/client/ui'
import { platform } from 'one'
import { Dialog, Input, SafeArea, Scroll, TextArea } from 'one/ui'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  buildAppIconSvg,
  deriveAppSlug,
  deriveDefaultPackageName,
  isValidPackageName,
} from '../../lib/appIcon'
import { uploadPendingAttachments, type PendingAttachment } from '../../lib/attachments'
import { renderSvgToIconBlob, type PickedLogo } from '../../lib/iconUpload'
import { hapticImpact, hapticSelection, revokePreviewUri } from '../../lib/native'
import { STARTER_IDEAS } from '../../lib/starters'
import type { PlatformKey } from '../../lib/types'
import { joinSpeech, useDictation } from '../../lib/useDictation'
import { AttachTrigger } from '../chat/AttachTrigger'
import { DictationButton } from '../chat/DictationControls'
import { AppGlyphTile, DisposablInlineLoader } from '../design/Brand'
import { Glyph } from '../design/Icons'
import { PLATFORM_LABELS, PlatformTargetsDropdown } from '../design/PlatformSelector'
import { useWorkspace } from '../shell/WorkspaceContext'
import { LogoPickerButton } from './LogoPickerButton'

export function NewAppSheet() {
  const {
    newAppSheetOpen,
    setNewAppSheetOpen,
    setActiveTab,
    isDemo,
    connections,
    sendChatMessage,
    generateUploadUrl,
    showToast,
  } = useWorkspace()
  const [appName, setAppName] = useState('')
  const [packageName, setPackageName] = useState('')
  const [packageEdited, setPackageEdited] = useState(false)
  const [logoVariant, setLogoVariant] = useState(0)
  const [logoCustomized, setLogoCustomized] = useState(false)
  const [pickedLogo, setPickedLogo] = useState<PickedLogo | null>(null)
  const pickedLogoRef = useRef<PickedLogo | null>(null)
  pickedLogoRef.current = pickedLogo
  const [prompt, setPrompt] = useState('')
  const [targets, setTargets] = useState<PlatformKey[]>(['web', 'ios', 'android'])
  const [pendingFiles, setPendingFiles] = useState<PendingAttachment[]>([])
  const pendingFilesRef = useRef<PendingAttachment[]>([])
  pendingFilesRef.current = pendingFiles
  const [sending, setSending] = useState(false)
  const voice = useDictation(setPrompt)

  const githubOwner = connections.github?.owner ?? 'disposabl'
  const effectiveSlug = useMemo(
    () => deriveAppSlug(appName.trim() || prompt.trim().slice(0, 32) || 'my-app'),
    [appName, prompt],
  )
  const autoPackageName = useMemo(
    () => (appName.trim() ? deriveDefaultPackageName(appName, githubOwner) : ''),
    [appName, githubOwner],
  )
  const displayedPackageName = packageEdited ? packageName : autoPackageName
  const trimmedPackageName = displayedPackageName.trim().toLowerCase()
  const packageValid = !trimmedPackageName || isValidPackageName(trimmedPackageName)

  useEffect(() => {
    return () => {
      for (const att of pendingFilesRef.current) revokePreviewUri(att.uri)
      if (pickedLogoRef.current) revokePreviewUri(pickedLogoRef.current.uri)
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
    if (sending || !packageValid) return
    const clean = joinSpeech(prompt, voice.flush()).trim()
    const cleanName = appName.trim()
    if (!clean && !cleanName && !pendingFiles.length) return
    setSending(true)
    hapticImpact('medium')

    const platformList = targets.map((p) => PLATFORM_LABELS[p]).join(', ')
    const filesToSend: PendingAttachment[] = [...pendingFiles]
    let tempLogoUri: string | null = null
    let logoAttached = false

    try {
      if (pickedLogo) {
        filesToSend.unshift({
          id: `logo-${Date.now()}`,
          filename: pickedLogo.filename || 'app-icon.png',
          mediaType: pickedLogo.mediaType || 'image/png',
          uri: pickedLogo.uri,
          kind: 'image',
        })
        logoAttached = true
      } else if (logoCustomized || cleanName) {
        const svg = buildAppIconSvg(cleanName || 'My App', effectiveSlug, logoVariant)
        const rendered = await renderSvgToIconBlob(svg)
        if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
          tempLogoUri = URL.createObjectURL(rendered.blob)
          filesToSend.unshift({
            id: `logo-gen-${Date.now()}`,
            filename: rendered.filename,
            mediaType: rendered.contentType,
            uri: tempLogoUri,
            kind: 'image',
          })
          logoAttached = true
        }
      }

      const metaLines: string[] = []
      if (cleanName) metaLines.push(`App name: ${cleanName}`)
      if (trimmedPackageName) metaLines.push(`Package name: ${trimmedPackageName}`)
      metaLines.push(`Platforms: ${platformList}`)
      if (logoAttached) {
        metaLines.push(
          'Logo: Attached app icon (use as apps/app/public/app-icon.png and upload via disposabl apps update-branding)',
        )
      }
      const promptBody = clean || (cleanName ? `Build ${cleanName}` : '')
      const fullMessage = promptBody
        ? `${promptBody}\n\n${metaLines.join('\n')}`
        : metaLines.join('\n')

      const uploaded =
        filesToSend.length > 0 ? await uploadPendingAttachments(filesToSend, generateUploadUrl) : []
      pendingFilesRef.current = []
      pickedLogoRef.current = null
      setAppName('')
      setPackageName('')
      setPackageEdited(false)
      setLogoVariant(0)
      setLogoCustomized(false)
      setPickedLogo(null)
      setPrompt('')
      setPendingFiles([])
      setNewAppSheetOpen(false)
      setActiveTab('chat')
      const result = await sendChatMessage(fullMessage, uploaded)
      if (!isDemo) {
        for (const att of filesToSend) revokePreviewUri(att.uri)
      } else if (tempLogoUri && !uploaded.some((u) => u.previewUrl === tempLogoUri)) {
        revokePreviewUri(tempLogoUri)
      }
      if (result?.steered) showToast('Queued — steering active build')
    } catch {
      if (tempLogoUri) revokePreviewUri(tempLogoUri)
      showToast('Could not start build', 'error')
    } finally {
      setSending(false)
    }
  }

  const livePrompt = voice.phase === 'listening' ? joinSpeech(prompt, voice.transcript) : prompt
  const canSubmit =
    !sending && packageValid && Boolean(livePrompt.trim() || appName.trim() || pendingFiles.length)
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
                <div className="ds-identity-card">
                  <div className="ds-col" style={{ alignItems: 'center', gap: 6, flexShrink: 0 }}>
                    <AppGlyphTile
                      name={appName.trim() || 'New App'}
                      slug={effectiveSlug}
                      iconUrl={pickedLogo?.uri}
                      variantOffset={logoVariant}
                      size={52}
                    />
                    <div className="ds-row" style={{ gap: 4 }}>
                      <LogoPickerButton
                        label="Logo"
                        ariaLabel="Upload app logo"
                        compact
                        disabled={sending}
                        onPick={(logo) => {
                          if (pickedLogo) revokePreviewUri(pickedLogo.uri)
                          setPickedLogo(logo)
                          setLogoCustomized(true)
                        }}
                        onError={(msg) => showToast(msg, 'error')}
                      />
                      <button
                        type="button"
                        className="ds-btn ds-ghost-icon"
                        aria-label="Generate app logo"
                        disabled={sending}
                        style={{ width: 32, height: 32, minWidth: 32, minHeight: 32 }}
                        onClick={() => {
                          hapticSelection()
                          if (pickedLogo) {
                            revokePreviewUri(pickedLogo.uri)
                            setPickedLogo(null)
                          }
                          setLogoCustomized(true)
                          setLogoVariant((v) => v + 1)
                        }}
                      >
                        <Glyph name="sparkle" size={14} />
                      </button>
                    </div>
                  </div>

                  <div className="ds-identity-fields">
                    <Input
                      aria-label="App name"
                      placeholder="App name (e.g. Pocket Chef)"
                      value={appName}
                      onValueChange={setAppName}
                      className="ds-identity-input"
                    />
                    <Input
                      aria-label="Package name"
                      placeholder={`com.${githubOwner.toLowerCase().replace(/[^a-z0-9]/g, '') || 'disposabl'}.myapp`}
                      value={displayedPackageName}
                      onValueChange={(next) => {
                        setPackageEdited(true)
                        setPackageName(next)
                      }}
                      className="ds-identity-input ds-mono"
                    />
                    {!packageValid ? (
                      <span style={{ fontSize: 11.5, color: 'var(--ds-error)' }}>
                        Use lowercase letters, numbers, and dots (e.g. com.acme.myapp).
                      </span>
                    ) : null}
                  </div>
                </div>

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
                    <div className="ds-row" style={{ gap: 8 }}>
                      <AttachTrigger
                        count={pendingFiles.length}
                        disabled={sending}
                        onAdd={handleAddFiles}
                        onError={(msg) => showToast(msg, 'error')}
                      />
                      <PlatformTargetsDropdown value={targets} onChange={setTargets} />
                    </div>
                    <DictationButton
                      phase={voice.phase}
                      disabled={sending}
                      quietActive={canSubmit}
                      size={36}
                      onPress={() => void voice.toggle()}
                    />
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

            <div className="ds-sheet-footer" style={{ padding: '12px 20px 20px' }}>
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
                    <Glyph name="send" size={16} />
                  </>
                )}
              </button>
            </div>
          </SafeArea.View>
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Root>
  )
}
