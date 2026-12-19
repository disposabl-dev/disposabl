import { openExternalUrl } from '../../lib/native'

export function ProofVideo({ url, label }: { url: string; label?: string }) {
  return (
    <button
      type="button"
      onClick={() => void openExternalUrl(url)}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
        padding: '10px 14px',
        borderRadius: 12,
        border: '1px solid var(--ds-border)',
        backgroundColor: 'var(--ds-surface-2)',
        color: 'var(--ds-ink)',
        fontSize: 13,
        fontWeight: 600,
      }}
    >
      <span>{label ?? 'Verification Video'}</span>
      <span style={{ color: 'var(--ds-emerald)', fontSize: 12 }}>Play</span>
    </button>
  )
}
