import { useRef } from 'react'
import type { PickedLogo } from '../../lib/iconUpload'
import { Glyph } from '../design/Icons'

export function LogoPickerButton({
  label = 'Upload logo',
  ariaLabel = 'Upload app logo',
  disabled,
  compact = false,
  onPick,
}: {
  label?: string
  ariaLabel?: string
  disabled?: boolean
  compact?: boolean
  onPick: (logo: PickedLogo) => void
  onError?: (msg: string) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)

  const handleFiles = (files: FileList | null) => {
    const file = files?.[0]
    if (!file) return
    onPick({
      uri: URL.createObjectURL(file),
      filename: file.name || 'app-icon.png',
      mediaType: file.type || 'image/png',
    })
  }

  return (
    <span style={{ position: 'relative', display: 'inline-flex', flexShrink: 0 }}>
      <button
        type="button"
        className={compact ? 'ds-btn ds-secondary-pill ds-pill-sm' : 'ds-btn ds-secondary-pill'}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => inputRef.current?.click()}
      >
        <Glyph name="image" size={13.5} />
        <span>{label}</span>
      </button>
      <input
        ref={inputRef}
        type="file"
        disabled={disabled}
        tabIndex={-1}
        aria-hidden="true"
        accept="image/png,image/jpeg,image/webp,image/svg+xml"
        onChange={(e) => {
          handleFiles(e.currentTarget.files)
          e.currentTarget.value = ''
        }}
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          opacity: 0,
          fontSize: 0,
          cursor: disabled ? 'default' : 'pointer',
        }}
      />
    </span>
  )
}
