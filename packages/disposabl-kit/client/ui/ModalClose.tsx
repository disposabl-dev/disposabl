import './ui.css'
import { Button as UiButton } from 'one/ui'

export function ModalClose({ onClose, label = 'Close' }: { onClose: () => void; label?: string }) {
  return (
    <UiButton className="dsui-btn dsui-btn-ghost dsui-btn-sm" aria-label={label} onClick={onClose}>
      {label}
    </UiButton>
  )
}
