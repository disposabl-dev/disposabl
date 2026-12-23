import { Android } from 'one/android'

export function ModalClose({ onClose, label = 'Close' }: { onClose: () => void; label?: string }) {
  return (
    <Android.IconButton accessibilityLabel={label} onClick={onClose}>
      <Android.Icon name="close" />
    </Android.IconButton>
  )
}
