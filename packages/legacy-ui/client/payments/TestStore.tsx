import { Button, Dialog } from 'one/ui'
import type { Id } from '../../../backend/convex/_generated/dataModel'
import { isSubscription, type Product } from '../../payments'

export type TestOrder = { product: Product; id: Id<'testOrders'> } | { product: Product; end: true }

type Props = {
  order: TestOrder
  es: boolean
  busy: boolean
  error: string
  close: (declined?: boolean) => void
  confirm: () => void
}

// Use One's native sheet on both platforms. Never show a system-store brand
// or imply that a test purchase will charge a card or renew automatically.
export function TestStore({ order, es, busy, error, close, confirm }: Props) {
  const { product } = order
  const end = 'end' in order
  const subscription = isSubscription(product)
  const amount = product.credits.toLocaleString() + (es ? ' créditos' : ' credits')
  const label = product.name
  const action = end
    ? es
      ? 'Finalizar suscripción de prueba'
      : 'End test subscription'
    : subscription
      ? es
        ? 'Probar suscripción'
        : 'Test subscription'
      : es
        ? 'Probar compra'
        : 'Test purchase'

  return (
    <Dialog.Root
      open
      presentation="sheet"
      onOpenChange={(open) => {
        if (!open && !busy) close()
      }}
    >
      <Dialog.Viewport>
        <Dialog.Popup className="payments test-store">
          <Dialog.Title className="test-store-title">
            {es ? 'Tienda de prueba' : 'Test Store'}
          </Dialog.Title>
          <div className="payment-plan">
            <span className="payment-label">
              <strong>{label}</strong>
              <span className="payment-caption">{amount}</span>
            </span>
            <strong>
              ${product.dollars}
              {subscription ? (es ? '/mes' : '/mo') : ''}
            </strong>
          </div>
          <Dialog.Description className="payment-caption">
            {end
              ? es
                ? 'Perderás los créditos del plan ahora. Mantendrás las recargas.'
                : 'Plan credits will expire now. You’ll keep your top-up credits.'
              : subscription
                ? es
                  ? 'Prueba de 30 días. No se cobrará dinero ni se renovará automáticamente.'
                  : 'Simulate 30 days of access. No charge or automatic renewal.'
                : es
                  ? 'Recarga de prueba única. No se cobrará dinero.'
                  : 'One-time test top-up. You won’t be charged.'}
          </Dialog.Description>
          {error && <span role="alert">{error}</span>}
          <Button className="payment-buy" disabled={busy} onClick={confirm}>
            {busy ? (es ? 'Procesando…' : 'Processing…') : action}
          </Button>
          {!end && (
            <Button className="payment-ghost" disabled={busy} onClick={() => close(true)}>
              {es ? 'Simular rechazo' : 'Simulate decline'}
            </Button>
          )}
          <Button className="payment-ghost" disabled={busy} onClick={() => close()}>
            {es ? 'Cancelar' : 'Cancel'}
          </Button>
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Root>
  )
}
