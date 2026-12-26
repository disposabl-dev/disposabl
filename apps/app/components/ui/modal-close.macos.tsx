import { macOS } from 'one/macos'

export function ModalClose({ onClose, label = 'Close' }: { onClose: () => void; label?: string }) {
  return (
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
}

export function ModalCloseSpacer() {
  return <span className="w-8 shrink-0" aria-hidden="true" />
}
