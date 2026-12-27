import { Button } from '@disposabl/kit/client/ui'
import { Glyph } from '../design/Icons'

export type ModalCloseProps = { onClose: () => void; label?: string }

export const ModalClose = ({ onClose, label = 'Close' }: ModalCloseProps) => (
  <Button
    variant="ghost"
    size="icon"
    aria-label={label}
    onClick={onClose}
    className="h-11 w-11 min-h-11 min-w-11 rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground sm:h-9 sm:w-9 sm:min-h-9 sm:min-w-9"
  >
    <Glyph name="close" size={16} />
  </Button>
)

export const ModalCloseSpacer = () => <span className="w-11 shrink-0 sm:w-9" aria-hidden="true" />
