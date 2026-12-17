export function ProofVideo({ url, label }: { url: string; label?: string }) {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        borderRadius: 12,
        overflow: 'hidden',
        border: '1px solid var(--ds-border)',
        backgroundColor: 'var(--ds-surface-2)',
      }}
    >
      <video
        src={url}
        controls
        playsInline
        muted
        loop
        preload="metadata"
        style={{ width: '100%', maxHeight: 420, display: 'block', backgroundColor: '#0d1117' }}
      />
      {label ? (
        <span
          style={{
            fontSize: 11,
            fontWeight: 600,
            color: 'var(--ds-ink-secondary)',
            padding: '0 10px 8px',
          }}
        >
          {label}
        </span>
      ) : null}
    </div>
  )
}
