import { pickLogoFile, type PickedLogo } from '../../lib/iconUpload'
import { hapticSelection } from '../../lib/native'
import { Glyph } from '../design/Icons'

export function LogoPickerButton({
  label = 'Upload logo',
  ariaLabel = 'Upload app logo',
  disabled,
  compact = false,
  onPick,
  onError,
}: {
  label?: string
  ariaLabel?: string
  disabled?: boolean
  compact?: boolean
  onPick: (logo: PickedLogo) => void
  onError?: (msg: string) => void
}) {
  const handlePick = async () => {
    hapticSelection()
    try {
      const picked = await pickLogoFile()
      if (picked) onPick(picked)
    } catch {
      onError?.('Image picker unavailable')
    }
  }

  return (
    <button
      type="button"
      className={compact ? 'ds-btn ds-secondary-pill ds-pill-sm' : 'ds-btn ds-secondary-pill'}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => void handlePick()}
    >
      <Glyph name="image" size={13.5} />
      <span>{label}</span>
    </button>
  )
}
