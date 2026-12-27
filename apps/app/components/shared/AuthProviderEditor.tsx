import { platform } from 'one'
import { useEffect, useState, type MutableRefObject } from 'react'
import { extractAppleKeyIdFromFilename, extractGoogleFromJson } from '../../lib/settingsData'
import { cn } from '../../lib/utils'
import { ActionBtn, ErrorText, INPUT_CLS, TextField } from './SettingRow'

const FILE_CLS =
  'inline-flex cursor-pointer items-center gap-1 rounded-md border border-input bg-card px-2 py-1 text-xs font-medium text-foreground hover:bg-accent'

async function pickFile(e: { target: unknown }) {
  const el = e.target as { files?: ArrayLike<File>; value?: string } | null
  const file = el?.files?.[0]
  if (!file) return null
  const text = await file.text()
  if (el) el.value = ''
  return { name: file.name, text }
}

function FileArea(p: {
  label: string
  btn: string
  accept: string
  rows: number
  placeholder: string
  value: string
  onChange: (v: string) => void
  onPick: (f: { name: string; text: string }) => void
}) {
  return (
    <div className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
      <div className="flex items-center justify-between gap-2">
        <span>{p.label}</span>
        {platform === 'web' ? (
          <label className={FILE_CLS}>
            <span>{p.btn}</span>
            <input
              type="file"
              accept={p.accept}
              className="hidden"
              onChange={(e) => void pickFile(e).then((f) => f && p.onPick(f))}
            />
          </label>
        ) : null}
      </div>
      <textarea
        className={cn(INPUT_CLS, 'min-h-16 resize-none')}
        rows={p.rows}
        placeholder={p.placeholder}
        value={p.value}
        onChange={(e) => p.onChange(e.target.value)}
      />
    </div>
  )
}

function Footer(p: {
  canRm: boolean
  busy?: boolean
  disabled?: boolean
  label: string
  busyLbl?: string
  onRm?: () => void
  onSave: () => void
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      {p.canRm && p.onRm ? (
        <ActionBtn danger disabled={p.busy} onClick={p.onRm}>
          Remove
        </ActionBtn>
      ) : (
        <span />
      )}
      <ActionBtn variant="default" disabled={p.busy || p.disabled} onClick={p.onSave}>
        {p.busy ? (p.busyLbl ?? 'Saving…') : p.label}
      </ActionBtn>
    </div>
  )
}

export function AuthProviderEditor(p: {
  provider: 'apple' | 'google'
  saved?: { teamId: string; keyId: string } | null
  initialClientId?: string
  hasSaved?: boolean
  secretPlaceholder?: string
  saveLabel: string
  savingLabel?: string
  disabled?: boolean
  demoNote?: string
  busy?: boolean
  error?: string | null
  draftRef?: MutableRefObject<{
    get: () => Record<string, string | undefined>
    clear: () => void
  } | null>
  onSave?: (d: Record<string, string | undefined>) => Promise<boolean | void>
  onRemove?: () => Promise<void>
}) {
  const isApple = p.provider === 'apple'
  const [f1, setF1] = useState(isApple ? (p.saved?.teamId ?? '') : (p.initialClientId ?? ''))
  const [f2, setF2] = useState(isApple ? (p.saved?.keyId ?? '') : '')
  const [blob, setBlob] = useState('')
  const [fileName, setFileName] = useState('')
  const [parseErr, setParseErr] = useState<string | null>(null)

  const buildDraft = () =>
    isApple
      ? {
          teamId: (f1 || p.saved?.teamId || '').trim() || undefined,
          keyId: (f2 || p.saved?.keyId || '').trim() || undefined,
          privateKey: blob.trim() || undefined,
          fileName: fileName || undefined,
        }
      : {
          clientId: f1.trim() || undefined,
          clientSecret: f2.trim() || undefined,
          clientSecretJson: blob.trim() || undefined,
        }

  const clearDraft = () => {
    setBlob('')
    setFileName('')
    if (!isApple) setF2('')
  }

  if (p.draftRef) p.draftRef.current = { get: buildDraft, clear: clearDraft }
  useEffect(
    () => () => {
      if (p.draftRef) p.draftRef.current = null
    },
    [p.draftRef],
  )

  useEffect(() => {
    if (isApple && p.saved) {
      setF1((v) => v || p.saved!.teamId)
      setF2((v) => v || p.saved!.keyId)
    } else if (!isApple && p.initialClientId) setF1((v) => v || p.initialClientId!)
  }, [isApple, p.initialClientId, p.saved])

  const applyJson = (raw: string, strict: boolean) => {
    setBlob(raw)
    const parsed = extractGoogleFromJson(raw)
    if (parsed) {
      setF1(parsed.clientId)
      setF2(parsed.clientSecret)
      setParseErr(null)
    } else if (strict)
      setParseErr('Could not find web.client_id and web.client_secret in this JSON file.')
  }

  const save = async () => {
    if (!p.onSave || p.busy || p.disabled) return
    setParseErr(null)
    if ((await p.onSave(buildDraft())) !== false) clearDraft()
  }

  if (p.demoNote && !isApple)
    return <span className="text-xs text-muted-foreground">{p.demoNote}</span>

  return (
    <>
      {isApple ? (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <TextField
            label="Team ID"
            placeholder="XP9JVYA69J"
            upper
            disabled={p.disabled}
            value={f1}
            onChange={setF1}
          />
          <TextField
            label="Key ID"
            placeholder="Auto from .p8 file"
            upper
            disabled={p.disabled}
            value={f2}
            onChange={setF2}
          />
        </div>
      ) : null}
      {p.demoNote ? (
        <span className="text-xs text-muted-foreground">{p.demoNote}</span>
      ) : (
        <>
          <FileArea
            label={
              isApple
                ? p.saved
                  ? 'Replace .p8 private key (optional)'
                  : '.p8 Private key'
                : 'Google Cloud OAuth JSON (optional)'
            }
            btn={isApple ? fileName || 'Upload .p8' : 'Upload JSON'}
            accept={isApple ? '.p8,.pem,.txt' : '.json,application/json'}
            rows={isApple ? 3 : 2}
            placeholder={
              isApple
                ? '-----BEGIN PRIVATE KEY-----'
                : 'Paste client_secret_*.json to auto-fill Client ID & Secret'
            }
            value={blob}
            onChange={(v) => (isApple ? setBlob(v) : applyJson(v, false))}
            onPick={({ name, text }) => {
              if (isApple) {
                setFileName(name)
                setBlob(text.trim())
                const kid = extractAppleKeyIdFromFilename(name)
                if (kid) setF2(kid)
              } else applyJson(text.trim(), true)
            }}
          />
          {!isApple ? (
            <>
              <TextField
                label="Client ID"
                placeholder="1234567890-xxx.apps.googleusercontent.com"
                value={f1}
                onChange={setF1}
              />
              <TextField
                label="Client Secret"
                type="password"
                placeholder={p.secretPlaceholder ?? 'GOCSPX-…'}
                value={f2}
                onChange={setF2}
              />
            </>
          ) : null}
          <ErrorText error={parseErr ?? p.error} />
          <Footer
            canRm={Boolean(isApple ? p.saved : p.hasSaved)}
            busy={p.busy}
            disabled={p.disabled}
            label={p.saveLabel}
            busyLbl={p.savingLabel}
            onRm={p.onRemove ? () => void p.onRemove!() : undefined}
            onSave={() => void save()}
          />
        </>
      )}
    </>
  )
}
