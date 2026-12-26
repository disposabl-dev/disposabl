import { Android } from 'one/android'

export function ModalClose({ onClose, label = 'Close' }: { onClose: () => void; label?: string }) {
  return (
    <Android.IconButton accessibilityLabel={label} enabled onClick={onClose}>
      <Android.Icon name="close" />
    </Android.IconButton>
  )
}

export function ModalCloseSpacer() {
  return <span className="w-12 shrink-0" aria-hidden="true" />
}
