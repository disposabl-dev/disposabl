import { useAction, useMutation } from 'convex/react'
import { useEffect, useRef, useState } from 'react'
import { api } from '../../../../packages/backend/convex/_generated/api'
import { hapticNotification, hapticSelection } from '../../lib/native'
import { extractAppleKeyIdFromFilename } from '../../lib/settingsData'
import { FileArea } from '../shared/AuthProviderEditor'
import { ActionBtn, ErrorText, TextField, useBusyTask } from '../shared/SettingRow'
import { Segmented } from '../ui/segmented'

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
  const { anyBusy: busy, errs, setErr, run } = useBusyTask<'apns'>()
  const [env, setEnv] = useState<ApnsEnv>(() => initEnv(saved))
  const [teamId, setTeamId] = useState(saved?.teamId ?? '')
  const [keyId, setKeyId] = useState('')
  const [pem, setPem] = useState('')
  const [fileName, setFileName] = useState('')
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
  const clear = () => {
    setKeyId('')
    setPem('')
    setFileName('')
    setErr('apns', null)
  }

  const onSave = () => {
    const team = (teamId || saved?.teamId || '').trim().toUpperCase()
    const kid = keyId.trim().toUpperCase()
    const key = pem.trim()
    if (!team) return setErr('apns', 'Enter your 10-character Apple Team ID.')
    if (!key) return setErr('apns', 'Upload or paste your APNs .p8 private key.')
    if (!kid) return setErr('apns', 'Enter the 10-character Key ID for this .p8 private key.')
    void run(
      'save',
      async () => {
        const res = await saveConnection({
          apns: {
            teamId: team,
            keyId: kid,
            privateKey: key,
            ...(fileName && { fileName }),
            environment: env,
          },
        })
        hapticNotification('success')
        if (res.apns) setTeamId(res.apns.teamId)
        clear()
        onSaved?.()
      },
      { slot: 'apns' },
    )
  }

  const onRemove = (slot: 'apns' | 'apnsProduction' | 'apnsSandbox') =>
    void run(
      slot,
      async () => {
        await disconnectSlot({ slot })
        clear()
        if (slot === 'apns') {
          setTeamId('')
          setEnv('both')
        } else setEnv(slot === 'apnsProduction' ? 'sandbox' : 'production')
        hapticSelection()
      },
      { slot: 'apns' },
    )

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
          clear()
        }}
      />
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <TextField
          label="Apple Team ID"
          placeholder="XP9JVYA69J"
          upper
          value={teamId}
          onChange={(v) => {
            touched.current.team = true
            setTeamId(v)
          }}
        />
        <TextField
          label="APNs Key ID"
          placeholder={hint ? `Saved: ${hint}` : 'Auto from AuthKey_*.p8'}
          upper
          value={keyId}
          onChange={setKeyId}
        />
      </div>
      <FileArea
        label=".p8 Private key (encrypted at rest)"
        btn={fileName || 'Upload .p8'}
        accept=".p8,.pem,.txt"
        rows={3}
        placeholder="-----BEGIN PRIVATE KEY-----"
        value={pem}
        onChange={setPem}
        onPick={({ name, text }) => {
          setFileName(name)
          setPem(text.trim())
          setKeyId(extractAppleKeyIdFromFilename(name) ?? '')
          setErr('apns', null)
        }}
      />
      <ErrorText error={errs.apns} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {removes.map(([slot, label]) => (
            <ActionBtn key={slot} disabled={busy} onClick={() => onRemove(slot)}>
              {label}
            </ActionBtn>
          ))}
        </div>
        <ActionBtn variant="default" disabled={busy} onClick={onSave}>
          {busy ? 'Saving…' : 'Save APNs key'}
        </ActionBtn>
      </div>
    </div>
  )
}
