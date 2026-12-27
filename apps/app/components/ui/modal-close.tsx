import { Button } from '@disposabl/kit/client/ui'

export function ModalClose({ onClose, label = 'Close' }: { onClose: () => void; label?: string }) {
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={label}
      onClick={onClose}
      className="h-11 w-11 min-h-11 min-w-11 rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground sm:h-9 sm:w-9 sm:min-h-9 sm:min-w-9"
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
    </Button>
  )
}

export function ModalCloseSpacer() {
  return <span className="w-11 shrink-0 sm:w-9" aria-hidden="true" />
}
