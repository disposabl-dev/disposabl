import type { TestOrder } from '@disposabl/kit/client/payments'
import { isSubscription } from '../../../../payments'
import { Button } from '../ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../ui/dialog'

export function TestStoreDialog({
  order,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  order: TestOrder
  busy: boolean
  error: string
  onClose: (declined?: boolean) => void
  onConfirm: () => void
}) {
  const { product } = order
  const end = 'end' in order
  const subscription = isSubscription(product)
  const amount = `${product.credits.toLocaleString()} credits`
  const action = end
    ? 'End test subscription'
    : subscription
      ? 'Test subscription'
      : 'Test purchase'

  return (
    <Dialog
      open
      presentation="sheet"
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent showCloseButton={false}>
        <DialogHeader className="pr-0">
          <DialogTitle>Test Store</DialogTitle>
          <DialogDescription>
            {end
              ? 'Plan credits will expire now. You’ll keep your top-up credits.'
              : subscription
                ? 'Simulate 30 days of access. No charge or automatic renewal.'
                : 'One-time test top-up. You won’t be charged.'}
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-muted/50 px-4 py-3">
          <div className="flex flex-col gap-0.5">
            <strong className="text-sm font-semibold text-foreground">{product.name}</strong>
            <span className="text-xs text-muted-foreground">{amount}</span>
          </div>
          <strong className="text-base font-semibold text-foreground tabular-nums">
            ${product.dollars}
            {subscription ? '/mo' : ''}
          </strong>
        </div>

        {error && (
          <p
            role="alert"
            className="m-0 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            {error}
          </p>
        )}

        <div className="flex flex-col gap-2">
          <Button size="lg" className="w-full" disabled={busy} onClick={onConfirm}>
            {busy ? 'Processing…' : action}
          </Button>
          {!end && (
            <Button
              variant="outline"
              size="lg"
              className="w-full"
              disabled={busy}
              onClick={() => onClose(true)}
            >
              Simulate decline
            </Button>
          )}
          <Button
            variant="ghost"
            size="lg"
            className="w-full"
            disabled={busy}
            onClick={() => onClose()}
          >
            Cancel
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
