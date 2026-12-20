import './feedback.css'
import { useMutation } from 'convex/react'
import type { FunctionReference } from 'convex/server'
import { platform as onePlatform, usePathname } from 'one'
import { Button, Dialog, TextArea } from 'one/ui'
import { useState } from 'react'
import { Segmented } from '../ui'
import { pickFiles, type PickedFile } from './picker'

const MAX_FILES = 5

export type FeedbackApi = {
  uploadUrl: FunctionReference<'mutation', 'public', Record<string, never>, { uploadUrl: string; maxBytes: number }>
  submit: FunctionReference<'mutation', 'public', Record<string, unknown>, { accepted: true; reportId: string }>
}

export function FeedbackForm({ api, onClose }: { api: FeedbackApi; onClose: () => void }) {
  const route = usePathname()
  const getUploadUrl = useMutation(api.uploadUrl)
  const submitReport = useMutation(api.submit)
  const [kind, setKind] = useState<'bug' | 'feedback'>('bug')
  const [message, setMessage] = useState('')
  const [files, setFiles] = useState<PickedFile[]>([])
  const [busy, setBusy] = useState(false)
  const [reportId, setReportId] = useState('')
  const [error, setError] = useState('')

  const trimmed = message.trim()
  const canSubmit = !busy && trimmed.length > 0 && trimmed.length <= 16_000

  async function attach() {
    if (busy || files.length >= MAX_FILES) return
    setError('')
    try {
      const picked = await pickFiles()
      setFiles((prev) => [...prev, ...picked.filter((f) => !prev.some((p) => p.id === f.id))].slice(0, MAX_FILES))
    } catch {
      setError('Couldn’t attach files.')
    }
  }

  async function submit() {
    if (!canSubmit) return
    setBusy(true)
    setError('')
    try {
      const attachments = await Promise.all(
        files.slice(0, MAX_FILES).map(async (file) => {
          const [{ uploadUrl, maxBytes }, bytes] = await Promise.all([getUploadUrl({}), file.read()])
          if (!bytes.byteLength || bytes.byteLength > maxBytes) throw new Error(`${file.name} exceeds 10 MB.`)
          const up = await fetch(uploadUrl, { method: 'POST', headers: { 'Content-Type': file.type }, body: bytes })
          const json = up.ok ? ((await up.json().catch(() => null)) as { storageId?: string } | null) : null
          if (!json?.storageId) throw new Error(`Couldn’t upload ${file.name}.`)
          return { storageId: json.storageId, filename: file.name, contentType: file.type }
        }),
      )
      const platform = onePlatform ?? 'web'
      const res = await submitReport({
        kind,
        message: trimmed,
        source: 'human',
        platform,
        context: JSON.stringify({ route, platform }),
        ...(attachments.length ? { attachments } : {}),
      })
      setReportId(res.reportId)
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Couldn’t send report.')
    } finally {
      setBusy(false)
    }
  }

  if (reportId) {
    return (
      <div className="feedback-form">
        <h2>Note received</h2>
        <p className="feedback-note" role="status">
          We’ll review your report and follow up if needed.
        </p>
        <div className="feedback-row feedback-end">
          <Button className="feedback-btn feedback-primary" onClick={onClose}>Done</Button>
        </div>
      </div>
    )
  }

  return (
    <div className="feedback-form">
      <h2>Report a bug or feedback</h2>
      <Segmented
        aria-label="Report type"
        value={kind}
        options={[
          { value: 'bug', label: 'Bug' },
          { value: 'feedback', label: 'Feedback' },
        ]}
        onChange={setKind}
      />
      <TextArea
        className="feedback-input"
        rows={5}
        maxLength={16_000}
        disabled={busy}
        value={message}
        onValueChange={setMessage}
        placeholder={kind === 'bug' ? 'What happened and how can we reproduce it?' : 'Share your idea or feedback…'}
        aria-label="Description"
      />
      <div className="feedback-row feedback-wrap">
        <Button className="feedback-btn" disabled={busy || files.length >= MAX_FILES} onClick={() => void attach()}>
          Attach files ({files.length}/{MAX_FILES})
        </Button>
        {files.map((file) => (
          <div key={file.id} className="feedback-chip">
            <span>{file.name}</span>
            <Button aria-label={`Remove ${file.name}`} disabled={busy} onClick={() => setFiles((p) => p.filter((x) => x.id !== file.id))}>
              <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.65} strokeLinecap="round" aria-hidden="true">
                <path d="M6 6l12 12M18 6 6 18" />
              </svg>
            </Button>
          </div>
        ))}
      </div>
      <p className="feedback-note">Route and platform are included automatically; secrets are scrubbed.</p>
      {error ? <p className="feedback-error" role="alert">{error}</p> : null}
      <div className="feedback-row feedback-end">
        <Button className="feedback-btn" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button className="feedback-btn feedback-primary" disabled={!canSubmit} onClick={() => void submit()}>
          {busy ? 'Sending…' : 'Send'}
        </Button>
      </div>
    </div>
  )
}

export function FeedbackButton({ api, className = 'feedback-trigger', label = 'Feedback' }: { api: FeedbackApi; className?: string; label?: string }) {
  const [open, setOpen] = useState(false)
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger className={className}>{label}</Dialog.Trigger>
      <Dialog.Viewport className="auth-overlay" aria-label="Report a bug or feedback">
        <Dialog.Backdrop className="auth-backdrop" />
        <Dialog.Popup className="auth-dialog">
          {open ? <FeedbackForm api={api} onClose={() => setOpen(false)} /> : null}
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Root>
  )
}
