import { iOS } from 'one/ios'

export function ModalClose({ onClose, label = 'Close' }: { onClose: () => void; label?: string }) {
  return (
    <iOS.Button
      accessibilityLabel={label}
      systemImage="xmark"
      onPress={onClose}
      swiftStyle={{ controlSize: 'regular', buttonStyle: 'glass', buttonBorderShape: 'circle' }}
      style={{ width: 44, height: 44 }}
    />
  )
}

export function ModalCloseSpacer() {
  return <span className="w-11 shrink-0" aria-hidden="true" />
}
