import { useAction, useMutation } from 'convex/react'
import { platform } from 'one'
import { useEffect, useRef, useState } from 'react'
import { api } from '../../../../packages/backend/convex/_generated/api'
import { hapticNotification, hapticSelection } from '../../lib/native'
import { extractAppleKeyIdFromFilename, settingsErrorMessage } from '../../lib/settingsData'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Segmented } from '../ui/segmented'
import { Textarea } from '../ui/textarea'

export type SavedApnsSummary = {
  teamId: string
  production?: { keyId: string }
  sandbox?: { keyId: string }
} | null
type ApnsEnv = 'both' | 'production' | 'sandbox'

const ENV_OPTS = [
  { value: 'both', label: 'Sandbox & Prod' },
  { value: 'production', label: 'Production' },
  { value: 'sandbox', label: 'Sandbox' },
] as const
const initEnv = (s: SavedApnsSummary): ApnsEnv =>
  !s || (s.production && s.sandbox && s.production.keyId === s.sandbox.keyId)
    ? 'both'
    : s.production
      ? 'production'
      : 'sandbox'

export function ApnsCredentialsForm({
  saved,
  compact = false,
  onSaved,
}: {
  saved: SavedApnsSummary
  compact?: boolean
  onSaved?: () => void
}) {
  const saveConnection = useAction(api.connections.index.save)
  const disconnectSlot = useMutation(api.connections.index.disconnect)
  const [env, setEnv] = useState<ApnsEnv>(() => initEnv(saved))
  const [teamId, setTeamId] = useState(saved?.teamId ?? '')
  const [keyId, setKeyId] = useState('')
  const [pem, setPem] = useState('')
  const [fileName, setFileName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const touched = useRef({ env: false, team: false })

  useEffect(() => {
    if (!saved) return
    if (!touched.current.env) setEnv(initEnv(saved))
    if (!touched.current.team && saved.teamId) setTeamId(saved.teamId)
  }, [saved])

  const hint =
    env === 'production'
      ? saved?.production?.keyId
      : env === 'sandbox'
        ? saved?.sandbox?.keyId
        : saved?.production?.keyId === saved?.sandbox?.keyId
          ? saved?.production?.keyId
          : undefined
  const clearDraft = () => {
    setKeyId('')
    setPem('')
    setFileName('')
    setError(null)
  }

  const onFile = async (e: { target: unknown }) => {
    const input = e.target as { files?: ArrayLike<File>; value?: string } | null
    const file = input?.files?.[0]
    if (!file) return
    setFileName(file.name)
    setPem((await file.text()).trim())
    setKeyId(extractAppleKeyIdFromFilename(file.name) ?? '')
    setError(null)
    if (input) input.value = ''
  }

  const onSave = async () => {
    if (busy) return
    const team = (teamId || saved?.teamId || '').trim().toUpperCase()
    const kid = keyId.trim().toUpperCase()
    const key = pem.trim()
    if (!team) return setError('Enter your 10-character Apple Team ID.')
    if (!key) return setError('Upload or paste your APNs .p8 private key.')
    if (!kid) return setError('Enter the 10-character Key ID for this .p8 private key.')
    setBusy(true)
    setError(null)
    try {
      const res = await saveConnection({
        apns: {
          teamId: team,
          keyId: kid,
          privateKey: key,
          ...(fileName ? { fileName } : {}),
          environment: env,
        },
      })
      hapticNotification('success')
      if (res.apns) setTeamId(res.apns.teamId)
      clearDraft()
      onSaved?.()
    } catch (err) {
      hapticNotification('error')
      setError(settingsErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const onRemove = async (slot: 'apns' | 'apnsProduction' | 'apnsSandbox') => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await disconnectSlot({ slot })
      clearDraft()
      if (slot === 'apns') {
        setTeamId('')
        setEnv('both')
      } else setEnv(slot === 'apnsProduction' ? 'sandbox' : 'production')
      hapticSelection()
    } catch (err) {
      setError(settingsErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const removes =
    saved?.production && saved.sandbox
      ? ([
          ['apnsProduction', 'Remove prod'],
          ['apnsSandbox', 'Remove sandbox'],
        ] as const)
      : saved
        ? ([['apns', 'Remove']] as const)
        : []

  return (
    <div
      className={
        compact
          ? 'flex flex-col gap-2.5'
          : 'flex flex-col gap-2.5 border-t border-ds-border bg-ds-surface-2 px-3.5 pt-3 pb-3.5'
      }
    >
      <Segmented
        aria-label="APNs environment"
        value={env}
        options={[...ENV_OPTS]}
        onChange={(next) => {
          touched.current.env = true
          hapticSelection()
          setEnv(next)
          clearDraft()
        }}
      />
      <div className="flex flex-row flex-wrap gap-2.5">
        <label className="flex min-w-0 flex-[1_1_160px] flex-col gap-1.5 text-xs font-medium text-ds-ink-secondary">
          <span>Apple Team ID</span>
          <Input
            className="font-mono"
            placeholder="XP9JVYA69J"
            value={teamId}
            onValueChange={(v) => {
              touched.current.team = true
              setTeamId(v.toUpperCase())
            }}
          />
        </label>
        <label className="flex min-w-0 flex-[1_1_160px] flex-col gap-1.5 text-xs font-medium text-ds-ink-secondary">
          <span>APNs Key ID</span>
          <Input
            className="font-mono"
            placeholder={hint ? `Saved: ${hint}` : 'Auto from AuthKey_*.p8'}
            value={keyId}
            onValueChange={(v) => setKeyId(v.toUpperCase())}
          />
        </label>
      </div>
      <div className="flex flex-col gap-1.5 text-xs font-medium text-ds-ink-secondary">
        <div className="flex items-center justify-between gap-2.5">
          <span>.p8 Private key (encrypted at rest)</span>
          {platform === 'web' ? (
            <label className="inline-flex cursor-pointer items-center gap-1 rounded-[7px] border border-ds-border-strong bg-ds-surface px-2 py-[3px] text-[11.5px] font-medium text-ds-ink hover:bg-ds-hover">
              <span>{fileName || 'Upload .p8'}</span>
              <input
                type="file"
                accept=".p8,.pem,.txt"
                className="hidden"
                onChange={(e) => void onFile(e)}
              />
            </label>
          ) : null}
        </div>
        <Textarea
          className="min-h-20 font-mono text-xs"
          placeholder="-----BEGIN PRIVATE KEY-----"
          value={pem}
          onValueChange={setPem}
        />
      </div>
      {error ? (
        <span role="alert" className="text-[12.5px] leading-[1.4] text-ds-error">
          {error}
        </span>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {removes.map(([slot, label]) => (
            <Button
              key={slot}
              type="button"
              variant="outline"
              size="sm"
              className="min-h-11 sm:min-h-9"
              disabled={busy}
              onClick={() => void onRemove(slot)}
            >
              {label}
            </Button>
          ))}
        </div>
        <Button
          type="button"
          size="sm"
          className="min-h-11 sm:min-h-9"
          disabled={busy}
          onClick={() => void onSave()}
        >
          {busy ? 'Saving…' : 'Save APNs key'}
        </Button>
      </div>
    </div>
  )
}
