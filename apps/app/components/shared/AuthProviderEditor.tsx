import { platform } from 'one'
import { extractAppleKeyIdFromFilename, extractGoogleFromJson } from '../../lib/settingsData'
import { cn } from '@disposabl/kit/client/ui/utils'
import { ActionBtn, ErrorText, INPUT_CLS, TextField } from './SettingRow'

const FILE_CLS =
  'inline-flex cursor-pointer items-center gap-1 rounded-md border border-input bg-card px-2 py-1 text-xs font-medium text-foreground hover:bg-accent'

export type AppleAuthDraft = {
  teamId: string
  keyId: string
  privateKey: string
  fileName: string
}

export type GoogleAuthDraft = {
  clientId: string
  clientSecret: string
  json: string
  parseErr: string | null
}

export const emptyAppleDraft = (
  saved?: { teamId: string; keyId: string } | null,
): AppleAuthDraft => ({
  teamId: saved?.teamId ?? '',
  keyId: saved?.keyId ?? '',
  privateKey: '',
  fileName: '',
})

export const emptyGoogleDraft = (clientId = ''): GoogleAuthDraft => ({
  clientId,
  clientSecret: '',
  json: '',
  parseErr: null,
})

export const clearAppleSecret = (d: AppleAuthDraft): AppleAuthDraft => ({
  ...d,
  privateKey: '',
  fileName: '',
})

export const clearGoogleSecret = (d: GoogleAuthDraft): GoogleAuthDraft => ({
  ...d,
  clientSecret: '',
  json: '',
  parseErr: null,
})

export const buildApplePayload = (
  d: AppleAuthDraft,
  saved?: { teamId: string; keyId: string } | null,
) => ({
  teamId: (d.teamId || saved?.teamId || '').trim() || undefined,
  keyId: (d.keyId || saved?.keyId || '').trim() || undefined,
  privateKey: d.privateKey.trim() || undefined,
  fileName: d.fileName || undefined,
})

export const buildGooglePayload = (d: GoogleAuthDraft) => ({
  clientId: d.clientId.trim() || undefined,
  clientSecret: d.clientSecret.trim() || undefined,
  clientSecretJson: d.json.trim() || undefined,
})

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

type CommonProps = {
  saveLabel: string
  savingLabel?: string
  disabled?: boolean
  demoNote?: string
  busy?: boolean
  error?: string | null
  onSave?: () => Promise<boolean | void> | void
  onRemove?: () => Promise<void>
}

export type AuthProviderEditorProps = CommonProps &
  (
    | {
        provider: 'apple'
        saved?: { teamId: string; keyId: string } | null
        draft: AppleAuthDraft
        onDraftChange: (updater: (prev: AppleAuthDraft) => AppleAuthDraft) => void
      }
    | {
        provider: 'google'
        hasSaved?: boolean
        secretPlaceholder?: string
        draft: GoogleAuthDraft
        onDraftChange: (updater: (prev: GoogleAuthDraft) => GoogleAuthDraft) => void
      }
  )

export function AuthProviderEditor(p: AuthProviderEditorProps) {
  if (p.demoNote && p.provider === 'google')
    return <span className="text-xs text-muted-foreground">{p.demoNote}</span>

  const save = () => {
    if (!p.onSave || p.busy || p.disabled) return
    if (p.provider === 'google' && p.draft.parseErr)
      p.onDraftChange((d) => ({ ...d, parseErr: null }))
    void p.onSave()
  }

  if (p.provider === 'apple') {
    return (
      <>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <TextField
            label="Team ID"
            placeholder="XP9JVYA69J"
            upper
            disabled={p.disabled}
            value={p.draft.teamId}
            onChange={(teamId) => p.onDraftChange((d) => ({ ...d, teamId }))}
          />
          <TextField
            label="Key ID"
            placeholder="Auto from .p8 file"
            upper
            disabled={p.disabled}
            value={p.draft.keyId}
            onChange={(keyId) => p.onDraftChange((d) => ({ ...d, keyId }))}
          />
        </div>
        {p.demoNote ? (
          <span className="text-xs text-muted-foreground">{p.demoNote}</span>
        ) : (
          <>
            <FileArea
              label={p.saved ? 'Replace .p8 private key (optional)' : '.p8 Private key'}
              btn={p.draft.fileName || 'Upload .p8'}
              accept=".p8,.pem,.txt"
              rows={3}
              placeholder="-----BEGIN PRIVATE KEY-----"
              value={p.draft.privateKey}
              onChange={(privateKey) => p.onDraftChange((d) => ({ ...d, privateKey }))}
              onPick={({ name, text }) => {
                const kid = extractAppleKeyIdFromFilename(name)
                p.onDraftChange((d) => ({
                  ...d,
                  fileName: name,
                  privateKey: text.trim(),
                  keyId: kid ?? d.keyId,
                }))
              }}
            />
            <ErrorText error={p.error} />
            <Footer
              canRm={Boolean(p.saved)}
              busy={p.busy}
              disabled={p.disabled}
              label={p.saveLabel}
              busyLbl={p.savingLabel}
              onRm={p.onRemove ? () => void p.onRemove!() : undefined}
              onSave={save}
            />
          </>
        )}
      </>
    )
  }

  const applyJson = (raw: string, strict: boolean) => {
    const parsed = extractGoogleFromJson(raw)
    p.onDraftChange((d) =>
      parsed
        ? {
            ...d,
            json: raw,
            clientId: parsed.clientId,
            clientSecret: parsed.clientSecret,
            parseErr: null,
          }
        : {
            ...d,
            json: raw,
            parseErr: strict
              ? 'Could not find web.client_id and web.client_secret in this JSON file.'
              : !raw.trim()
                ? null
                : d.parseErr,
          },
    )
  }

  return (
    <>
      <FileArea
        label="Google Cloud OAuth JSON (optional)"
        btn="Upload JSON"
        accept=".json,application/json"
        rows={2}
        placeholder="Paste client_secret_*.json to auto-fill Client ID & Secret"
        value={p.draft.json}
        onChange={(v) => applyJson(v, false)}
        onPick={({ text }) => applyJson(text.trim(), true)}
      />
      <TextField
        label="Client ID"
        placeholder="1234567890-xxx.apps.googleusercontent.com"
        value={p.draft.clientId}
        onChange={(clientId) => p.onDraftChange((d) => ({ ...d, clientId, parseErr: null }))}
      />
      <TextField
        label="Client Secret"
        type="password"
        placeholder={p.secretPlaceholder ?? 'GOCSPX-…'}
        value={p.draft.clientSecret}
        onChange={(clientSecret) =>
          p.onDraftChange((d) => ({ ...d, clientSecret, parseErr: null }))
        }
      />
      <ErrorText error={p.error ?? p.draft.parseErr} />
      <Footer
        canRm={Boolean(p.hasSaved)}
        busy={p.busy}
        disabled={p.disabled}
        label={p.saveLabel}
        busyLbl={p.savingLabel}
        onRm={p.onRemove ? () => void p.onRemove!() : undefined}
        onSave={save}
      />
    </>
  )
}
