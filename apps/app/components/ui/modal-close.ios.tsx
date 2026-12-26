import { iOS } from 'one/ios'

export function ModalClose({ onClose, label = 'Close' }: { onClose: () => void; label?: string }) {
  return (
    <iOS.Button
      accessibilityLabel={label}
      systemImage="xmark"
      onPress={onClose}
      swiftStyle={{ controlSize: 'regular', buttonStyle: 'glass', buttonBorderShape: 'circle' }}
      style={{ width: 36, height: 36 }}
    />
  )
}
