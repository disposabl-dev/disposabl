import { iOS } from 'one/ios'
import type { ModalCloseProps } from './modal-close'

export const ModalClose = ({ onClose, label = 'Close' }: ModalCloseProps) => (
  <iOS.Button
    accessibilityLabel={label}
    systemImage="xmark"
    onPress={onClose}
    swiftStyle={{ controlSize: 'regular', buttonStyle: 'glass', buttonBorderShape: 'circle' }}
    style={{ width: 44, height: 44 }}
  />
)

export const ModalCloseSpacer = () => <span className="w-11 shrink-0" aria-hidden="true" />
