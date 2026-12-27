export function ProofVideo({ url, label }: { url: string; label?: string }) {
  return (
    <div className="flex flex-col gap-1.5 overflow-hidden rounded-xl border border-ds-border bg-ds-surface-2">
      <video
        src={url}
        controls
        playsInline
        muted
        loop
        preload="metadata"
        className="block max-h-[420px] w-full bg-[#0d1117]"
      />
      {label ? (
        <span className="px-2.5 pb-2 text-[11px] font-semibold text-ds-ink-secondary">{label}</span>
      ) : null}
    </div>
  )
}
