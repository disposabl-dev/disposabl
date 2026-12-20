import './ui.css'
import { Button as UiButton } from 'one/ui'

export function ModalClose({ onClose, label = 'Close' }: { onClose: () => void; label?: string }) {
  return (
    <UiButton
      className="dsui-btn dsui-btn-ghost dsui-close-btn"
      aria-label={label}
      onClick={onClose}
    >
      <svg
        width={16}
        height={16}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.65}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M6 6l12 12M18 6 6 18" />
      </svg>
    </UiButton>
  )
}
