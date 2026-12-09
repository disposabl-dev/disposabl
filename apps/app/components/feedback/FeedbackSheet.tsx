// Feedback sheet, ported from Exact's kit FeedbackSheet
// (packages/disposabl-kit/client/feedback.contract): Bug/Feedback toggle,
// description, up to 5 attachments, diagnostics switch, sent state.
//
// Stub submission: validates locally and records a local report id.
// WIRING: replace the local sent state with uploadFeedbackUrlRef per
// attachment + submitFeedbackRef (lib/feedback.ts) once the backend
// feedback functions exist; swap the local id for the server reportId.

import { useState } from 'react'
import { One } from 'one'
import * as UI from 'one/ui'
import { pulse } from '../../lib/prefsStorage'
import {
  MAX_FEEDBACK_ATTACHMENTS,
  validateFeedback,
  type FeedbackAttachment,
  type FeedbackKind,
} from '../../lib/feedback'
import { RADII, TOKENS } from '../../lib/tokens'

const PLACEHOLDERS: Record<FeedbackKind, string> = {
  bug: 'What went wrong, and what did you expect to happen?',
  feedback: 'What would make this app better?',
}

const popupStyle = {
  boxSizing: 'border-box',
  width: '100%',
  maxWidth: '30rem',
  maxHeight: '85vh',
  overflowY: 'auto',
  paddingTop: 20,
  paddingBottom: 20,
  paddingLeft: 20,
  paddingRight: 20,
  borderRadius: RADII.dialog,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surface,
  color: TOKENS.ink,
} satisfies One.CSSProperties

const trackStyle = {
  display: 'flex',
  flexDirection: 'row',
  alignItems: 'center',
  gap: 2,
  width: '100%',
  boxSizing: 'border-box',
  paddingTop: 3,
  paddingBottom: 3,
  paddingLeft: 3,
  paddingRight: 3,
  borderRadius: 10,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surfaceSubtle,
} satisfies One.CSSProperties

function segmentStyle(selected: boolean): One.CSSProperties {
  return {
    flex: 1,
    minHeight: 32,
    paddingTop: 5,
    paddingBottom: 5,
    paddingLeft: 10,
    paddingRight: 10,
    boxSizing: 'border-box',
    borderRadius: 8,
    border: selected ? `1px solid ${TOKENS.line}` : '1px solid transparent',
    backgroundColor: selected ? TOKENS.surface : 'transparent',
    color: selected ? TOKENS.ink : TOKENS.muted,
    fontSize: 13,
    fontWeight: 600,
    cursor: 'pointer',
  }
}

const outlinedButtonStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minHeight: 38,
  paddingLeft: 16,
  paddingRight: 16,
  borderRadius: RADII.control,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surface,
  color: TOKENS.ink,
  fontSize: 13.5,
  fontWeight: 600,
  cursor: 'pointer',
} satisfies One.CSSProperties

const primaryButtonStyle = {
  ...outlinedButtonStyle,
  backgroundColor: TOKENS.ink,
  color: TOKENS.paper,
  border: `1px solid ${TOKENS.ink}`,
}

export function FeedbackSheet({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [kind, setKind] = useState<FeedbackKind>('bug')
  const [description, setDescription] = useState('')
  const [attachments, setAttachments] = useState<FeedbackAttachment[]>([])
  const [includeDiagnostics, setIncludeDiagnostics] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [sentId, setSentId] = useState<string | null>(null)

  const resetForm = () => {
    setDescription('')
    setAttachments([])
    setError(null)
    setSentId(null)
  }

  const handleOpenChange = (next: boolean) => {
    if (!next && sentId) resetForm()
    onOpenChange(next)
  }

  const attachFiles = async () => {
    try {
      const picked = await One.DocumentPicker.getDocument({ multiple: true })
      if (picked.canceled || !picked.assets) return
      const next = [
        ...attachments,
        ...picked.assets.map((a) => ({ name: a.name, uri: a.uri })),
      ]
      if (next.length > MAX_FEEDBACK_ATTACHMENTS) {
        const msg = validateFeedback({ kind, description, attachments: next })
        setError(msg ?? 'You can attach at most 5 files.')
        return
      }
      setAttachments(next)
      setError(null)
      pulse('selection')
    } catch {
      setError('Could not open the file picker. Try again.')
    }
  }

  const submit = () => {
    const msg = validateFeedback({ kind, description, attachments })
    if (msg) {
      setError(msg)
      pulse('error')
      return
    }
    // WIRING: upload attachments (uploadFeedbackUrlRef) + submit
    // (submitFeedbackRef with kind/description/diagnosticsJson), then use
    // the server reportId here instead of the local id.
    void includeDiagnostics
    setError(null)
    setSentId(`local-${Date.now().toString(36)}`)
    pulse('success')
  }

  return (
    <UI.Dialog.Root open={open} onOpenChange={handleOpenChange} presentation="adaptive">
      <UI.Dialog.Viewport>
        <UI.Dialog.Backdrop />
        <UI.Dialog.Popup style={popupStyle}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <UI.Dialog.Title style={{ fontSize: 17, fontWeight: 700, margin: 0 }}>
                  {sentId ? 'Thanks for sharing' : 'Send feedback'}
                </UI.Dialog.Title>
                <UI.Dialog.Description style={{ fontSize: 12.5, color: TOKENS.muted, marginTop: 2 }}>
                  Screenshots and details help us find the problem faster.
                </UI.Dialog.Description>
              </div>
              <UI.Dialog.Close aria-label="Close" style={outlinedButtonStyle}>
                Close
              </UI.Dialog.Close>
            </div>

            {sentId ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <p role="status" style={{ fontSize: 14, lineHeight: '21px', color: TOKENS.muted, margin: 0 }}>
                  {`Thanks — report ${sentId} received.`}
                </p>
                <p style={{ fontSize: 13, lineHeight: '19px', color: TOKENS.muted, margin: 0 }}>
                  Your report has been received and queued for triage.
                </p>
                <div style={{ display: 'flex', flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
                  <button
                    type="button"
                    onClick={() => {
                      resetForm()
                      pulse('selection')
                    }}
                    style={outlinedButtonStyle}
                  >
                    Send another
                  </button>
                  <UI.Dialog.Close style={primaryButtonStyle}>Done</UI.Dialog.Close>
                </div>
              </div>
            ) : (
              <>
                <div role="group" aria-label="Feedback type" style={trackStyle}>
                  <button
                    type="button"
                    aria-pressed={kind === 'bug'}
                    onClick={() => setKind('bug')}
                    style={segmentStyle(kind === 'bug')}
                  >
                    Bug
                  </button>
                  <button
                    type="button"
                    aria-pressed={kind === 'feedback'}
                    onClick={() => setKind('feedback')}
                    style={segmentStyle(kind === 'feedback')}
                  >
                    Feedback
                  </button>
                </div>

                <UI.TextArea
                  aria-label="Description"
                  value={description}
                  onValueChange={(value) => setDescription(value)}
                  placeholder={PLACEHOLDERS[kind]}
                  rows={5}
                  maxLength={16000}
                  style={{
                    width: '100%',
                    minHeight: 112,
                    boxSizing: 'border-box',
                    paddingTop: 10,
                    paddingBottom: 10,
                    paddingLeft: 12,
                    paddingRight: 12,
                    borderRadius: 10,
                    border: `1px solid ${TOKENS.line}`,
                    backgroundColor: TOKENS.surfaceSubtle,
                    color: TOKENS.ink,
                    fontSize: 14,
                  }}
                />

                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <button
                      type="button"
                      onClick={() => void attachFiles()}
                      disabled={attachments.length >= MAX_FEEDBACK_ATTACHMENTS}
                      style={{
                        ...outlinedButtonStyle,
                        opacity: attachments.length >= MAX_FEEDBACK_ATTACHMENTS ? 0.5 : 1,
                      }}
                    >
                      Attach files
                    </button>
                    {attachments.map((attachment) => (
                      <span
                        key={attachment.uri}
                        style={{
                          display: 'inline-flex',
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 6,
                          paddingTop: 4,
                          paddingBottom: 4,
                          paddingLeft: 10,
                          paddingRight: 6,
                          borderRadius: 10,
                          border: `1px solid ${TOKENS.line}`,
                          backgroundColor: TOKENS.surfaceSubtle,
                          fontSize: 12,
                          color: TOKENS.ink,
                        }}
                      >
                        <span style={{ maxWidth: '12rem', overflowWrap: 'anywhere' }}>
                          {attachment.name}
                        </span>
                        <button
                          type="button"
                          aria-label={`Remove ${attachment.name}`}
                          onClick={() => setAttachments((prev) => prev.filter((a) => a.uri !== attachment.uri))}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            width: 24,
                            height: 24,
                            padding: 0,
                            borderRadius: 999,
                            border: 'none',
                            backgroundColor: 'transparent',
                            color: TOKENS.muted,
                            cursor: 'pointer',
                            flexShrink: 0,
                          }}
                        >
                          <span aria-hidden="true">✕</span>
                        </button>
                      </span>
                    ))}
                  </div>
                </div>

                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    paddingTop: 8,
                    borderTop: `1px solid ${TOKENS.line}`,
                  }}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ display: 'block', fontSize: 13, color: TOKENS.ink }}>
                      Include diagnostics
                    </span>
                    <span style={{ display: 'block', fontSize: 12, lineHeight: '17px', color: TOKENS.muted, marginTop: 2 }}>
                      Personal details in text and screenshots are automatically blurred when possible.
                    </span>
                  </div>
                  <UI.Switch.Root
                    aria-label="Include diagnostics"
                    checked={includeDiagnostics}
                    onCheckedChange={setIncludeDiagnostics}
                  >
                    <UI.Switch.Thumb />
                  </UI.Switch.Root>
                </div>

                {error ? (
                  <p role="alert" style={{ color: TOKENS.dangerText, fontSize: 12.5, lineHeight: '18px', margin: 0 }}>
                    {error}
                  </p>
                ) : null}

                <div style={{ display: 'flex', flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
                  <UI.Dialog.Close style={outlinedButtonStyle}>Cancel</UI.Dialog.Close>
                  <button
                    type="button"
                    onClick={submit}
                    disabled={description.trim() === ''}
                    style={{
                      ...primaryButtonStyle,
                      opacity: description.trim() === '' ? 0.5 : 1,
                      cursor: description.trim() === '' ? 'default' : 'pointer',
                    }}
                  >
                    Submit feedback
                  </button>
                </div>
              </>
            )}
          </div>
        </UI.Dialog.Popup>
      </UI.Dialog.Viewport>
    </UI.Dialog.Root>
  )
}
