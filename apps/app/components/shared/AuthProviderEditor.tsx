import { platform } from 'one'
import { TextArea } from 'one/ui'
import { extractAppleKeyIdFromFilename, extractGoogleFromJson } from '../../lib/settingsData'
import { cn } from '@disposabl/kit/client/ui/utils'
import { ActionBtn, ErrorText, INPUT_CLS, TextField } from './SettingRow'

export type AppleAuthDraft = { teamId: string; keyId: string; privateKey: string; fileName: string }
export type GoogleAuthDraft = {
  clientId: string
  clientSecret: string
  json: string
  parseErr: string | null
}

export const emptyAppleDraft = (s?: { teamId: string; keyId: string } | null): AppleAuthDraft => ({
  teamId: s?.teamId ?? '',
  keyId: s?.keyId ?? '',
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
  s?: { teamId: string; keyId: string } | null,
) => ({
  teamId: (d.teamId || s?.teamId || '').trim() || undefined,
  keyId: (d.keyId || s?.keyId || '').trim() || undefined,
  privateKey: d.privateKey.trim() || undefined,
  fileName: d.fileName || undefined,
})
export const buildGooglePayload = (d: GoogleAuthDraft) => ({
  clientId: d.clientId.trim() || undefined,
  clientSecret: d.clientSecret.trim() || undefined,
  clientSecretJson: d.json.trim() || undefined,
})

export const FileUploadBtn = (p: {
  label: string
  accept: string
  onPick: (f: { name: string; text: string }) => void
}) =>
  platform === 'web' ? (
    <label className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-input bg-card px-2 py-1 text-xs font-medium text-foreground hover:bg-accent">
      <span>{p.label}</span>
      <input
        type="file"
        accept={p.accept}
        className="hidden"
        onChange={(e) => {
          const el = e.target as { files?: ArrayLike<File>; value?: string } | null
          const file = el?.files?.[0]
          if (!file) return
          void file.text().then((text) => {
            if (el) el.value = ''
            p.onPick({ name: file.name, text })
          })
        }}
      />
    </label>
  ) : null

export const FileArea = (p: {
  label: string
  btn: string
  accept: string
  rows: number
  placeholder: string
  value: string
  onChange: (v: string) => void
  onPick: (f: { name: string; text: string }) => void
}) => (
  <div className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
    <div className="flex items-center justify-between gap-2">
      <span>{p.label}</span>
      <FileUploadBtn label={p.btn} accept={p.accept} onPick={p.onPick} />
    </div>
    <TextArea
      className={cn(INPUT_CLS, 'min-h-16 resize-none')}
      rows={p.rows}
      placeholder={p.placeholder}
      autoCapitalize="none"
      spellCheck={false}
      value={p.value}
      onValueChange={p.onChange}
    />
  </div>
)

export type AuthProviderEditorProps = {
  saveLabel: string
  savingLabel?: string
  disabled?: boolean
  demoNote?: string
  busy?: boolean
  error?: string | null
  onSave?: () => Promise<boolean | void> | void
  onRemove?: () => Promise<void>
} & (
  | {
      provider: 'apple'
      saved?: { teamId: string; keyId: string } | null
      draft: AppleAuthDraft
      onDraftChange: (u: (prev: AppleAuthDraft) => AppleAuthDraft) => void
    }
  | {
      provider: 'google'
      hasSaved?: boolean
      secretPlaceholder?: string
      draft: GoogleAuthDraft
      onDraftChange: (u: (prev: GoogleAuthDraft) => GoogleAuthDraft) => void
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
  const footer = (canRm: boolean) => (
    <div className="flex items-center justify-between gap-2">
      {canRm && p.onRemove ? (
        <ActionBtn danger disabled={p.busy} onClick={() => void p.onRemove!()}>
          Remove
        </ActionBtn>
      ) : (
        <span />
      )}
      <ActionBtn variant="default" disabled={p.busy || p.disabled} onClick={save}>
        {p.busy ? (p.savingLabel ?? 'Saving…') : p.saveLabel}
      </ActionBtn>
    </div>
  )

  if (p.provider === 'apple') {
    const patch = (u: Partial<AppleAuthDraft>) => p.onDraftChange((d) => ({ ...d, ...u }))
    return (
      <>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <TextField
            label="Team ID"
            placeholder="XP9JVYA69J"
            upper
            disabled={p.disabled}
            value={p.draft.teamId}
            onChange={(teamId) => patch({ teamId })}
          />
          <TextField
            label="Key ID"
            placeholder="Auto from .p8 file"
            upper
            disabled={p.disabled}
            value={p.draft.keyId}
            onChange={(keyId) => patch({ keyId })}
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
              onChange={(privateKey) => patch({ privateKey })}
              onPick={({ name, text }) =>
                p.onDraftChange((d) => ({
                  ...d,
                  fileName: name,
                  privateKey: text.trim(),
                  keyId: extractAppleKeyIdFromFilename(name) ?? d.keyId,
                }))
              }
            />
            <ErrorText error={p.error} />
            {footer(Boolean(p.saved))}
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
              : raw.trim()
                ? d.parseErr
                : null,
          },
    )
  }
  const patchG = (u: Partial<GoogleAuthDraft>) =>
    p.onDraftChange((d) => ({ ...d, ...u, parseErr: null }))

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
        onChange={(clientId) => patchG({ clientId })}
      />
      <TextField
        label="Client Secret"
        type="password"
        placeholder={p.secretPlaceholder ?? 'GOCSPX-…'}
        value={p.draft.clientSecret}
        onChange={(clientSecret) => patchG({ clientSecret })}
      />
      <ErrorText error={p.error ?? p.draft.parseErr} />
      {footer(Boolean(p.hasSaved))}
    </>
  )
}
