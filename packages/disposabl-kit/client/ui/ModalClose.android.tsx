import { Android } from 'one/android'

export function ModalClose({ onClose, label = 'Close' }: { onClose: () => void; label?: string }) {
  return (
    <Android.IconButton accessibilityLabel={label} onPress={onClose}>
      <Android.Icon name="close" />
    </Android.IconButton>
  )
}
