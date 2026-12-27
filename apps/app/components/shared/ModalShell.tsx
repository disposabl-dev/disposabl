import { Dialog, SafeArea, Scroll } from 'one/ui'
import type { ReactNode } from 'react'
import { cn } from '@disposabl/kit/client/ui/utils'
import type { AppItem } from '../../lib/types'
import { ModalClose } from '../ui/modal-close'

export type AppModalProps = { open: boolean; onOpenChange: (o: boolean) => void; app: AppItem }
const W = {
  sm: 'w-[min(480px,calc(100%-2rem))]',
  md: 'w-[min(520px,calc(100%-2rem))]',
  lg: 'w-[min(560px,calc(100%-2rem))]',
} as const
const POPUP =
  'relative z-61 flex max-h-[88dvh] flex-col rounded-2xl border border-input bg-card text-card-foreground shadow-xl outline-none data-[presentation=sheet]:max-h-[90dvh] data-[presentation=sheet]:w-full data-[presentation=sheet]:max-w-[560px] data-[presentation=sheet]:rounded-t-3xl data-[presentation=sheet]:rounded-b-none data-[presentation=sheet]:border-x-0 data-[presentation=sheet]:border-b-0'

export function ModalShell(p: {
  open: boolean
  onOpenChange: (o: boolean) => void
  ariaLabel: string
  title: string
  subtitle?: ReactNode
  leading?: ReactNode
  headerActions?: ReactNode
  footer?: ReactNode
  closeLabel?: string
  size?: keyof typeof W
  scrollable?: boolean
  tall?: boolean
  children: ReactNode
}) {
  if (!p.open) return null
  const header = (
    <div
      className={cn(
        'flex shrink-0 items-center justify-between gap-2.5',
        p.scrollable && 'px-5 pt-4 pb-3',
      )}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        {p.leading}
        <div className="flex min-w-0 flex-col gap-0.5">
          <Dialog.Title className="m-0 truncate text-lg leading-tight font-semibold text-card-foreground">
            {p.title}
          </Dialog.Title>
          {p.subtitle ? (
            <span className="truncate text-xs text-muted-foreground">{p.subtitle}</span>
          ) : null}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {p.headerActions}
        <ModalClose onClose={() => p.onOpenChange(false)} label={p.closeLabel ?? 'Close'} />
      </div>
    </div>
  )
  const cls = cn(
    POPUP,
    W[p.size ?? 'md'],
    p.scrollable
      ? cn(
          'overflow-hidden p-0',
          p.tall && 'h-[min(700px,88dvh)] data-[presentation=sheet]:h-[min(700px,90dvh)]',
        )
      : 'gap-4 overflow-y-auto p-5 data-[presentation=sheet]:pb-[calc(24px+env(safe-area-inset-bottom,0px))]',
  )
  return (
    <Dialog.Root open presentation="adaptive" onOpenChange={p.onOpenChange}>
      <Dialog.Viewport className="fixed inset-0 z-60 flex items-center justify-center p-4 data-[presentation=sheet]:items-end data-[presentation=sheet]:p-0">
        <Dialog.Backdrop className="fixed inset-0 bg-[light-dark(rgba(16,26,50,0.34),rgba(0,0,0,0.72))]" />
        <Dialog.Popup aria-label={p.ariaLabel} className={cls}>
          {p.scrollable ? (
            <SafeArea.View
              edges={['left', 'right', 'bottom']}
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
            >
              {header}
              <Scroll style={{ flex: 1, minHeight: 0 }} keyboardDismissMode="interactive">
                <div className="flex flex-col gap-4 px-5 pb-6">{p.children}</div>
              </Scroll>
              {p.footer ? (
                <div className="shrink-0 border-t border-border px-5 py-3">{p.footer}</div>
              ) : null}
            </SafeArea.View>
          ) : (
            <>
              {header}
              {p.children}
              {p.footer ? <div className="border-t border-border pt-3">{p.footer}</div> : null}
            </>
          )}
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Root>
  )
}
