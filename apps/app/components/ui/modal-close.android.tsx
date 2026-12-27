import { Android } from 'one/android'
import type { ModalCloseProps } from './modal-close'

export const ModalClose = ({ onClose, label = 'Close' }: ModalCloseProps) => (
  <Android.IconButton accessibilityLabel={label} enabled onClick={onClose}>
    <Android.Icon name="close" />
  </Android.IconButton>
)

export const ModalCloseSpacer = () => <span className="w-12 shrink-0" aria-hidden="true" />
