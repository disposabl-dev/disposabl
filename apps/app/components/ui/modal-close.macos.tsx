import { macOS } from 'one/macos'
import type { ModalCloseProps } from './modal-close'

export const ModalClose = ({ onClose, label = 'Close' }: ModalCloseProps) => (
  <macOS.Button
    title=""
    accessibilityLabel={label}
    systemImage="xmark"
    bordered={false}
    bezelStyle="glass"
    borderShape="circle"
    onPress={onClose}
    style={{ width: 32, height: 32 }}
  />
)

export const ModalCloseSpacer = () => <span className="w-8 shrink-0" aria-hidden="true" />
