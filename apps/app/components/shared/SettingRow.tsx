import { useRef, useState, type ReactNode } from 'react'
import { copyText, hapticNotification, hapticSelection } from '../../lib/native'
import { settingsErrorMessage } from '../../lib/settingsData'
import type { AppItem } from '../../lib/types'
import { cn } from '../../lib/utils'
import { canUseLiveConvex } from '../../lib/workspaceData'
import { Glyph, type GlyphName } from '../design/Icons'
import {
  useWorkspaceActions,
  useWorkspaceApps,
  useWorkspaceBilling,
} from '../shell/WorkspaceContext'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../ui/alert-dialog'
import { Button, type ButtonProps } from '../ui/button'

export const INPUT_CLS =
  'min-h-10 w-full rounded-lg border border-input bg-card px-2.5 py-2 font-mono text-xs leading-snug text-foreground placeholder:text-muted-foreground focus:border-foreground focus:outline-none disabled:opacity-50'
export const BRAND_BTN = 'border-transparent bg-brand text-brand-foreground hover:opacity-90'
export const radioDotCls = (on: boolean) =>
  cn(
    'h-[18px] w-[18px] shrink-0 rounded-full',
    on ? 'border-[5px] border-brand' : 'border-[1.5px] border-muted-foreground/60',
  )

export function useIsLiveApp(app: AppItem) {
  const { isDemo } = useWorkspaceApps()
  const { isAuthenticated } = useWorkspaceBilling()
  return (
    !isDemo &&
    isAuthenticated &&
    canUseLiveConvex() &&
    !app._id.startsWith('sample_') &&
    !app._id.startsWith('local_')
  )
}

export function useCopyToast() {
  const { showToast } = useWorkspaceActions()
  return (val: string, msg: string) => {
    void copyText(val)
    hapticSelection()
    showToast(msg, 'success')
  }
}

export function useBusyTask<S extends string = string>() {
  const { showToast } = useWorkspaceActions()
  const activeRef = useRef(new Set<string>())
  const [active, setActive] = useState<ReadonlySet<string>>(() => new Set())
  const [errs, setErrs] = useState<Partial<Record<S, string | null>>>({})
  const setErr = (slot: S, msg: string | null) => setErrs((e) => ({ ...e, [slot]: msg }))
  const isBusy = (key: string) => active.has(key)
  const run = async (
    key: string,
    fn: () => Promise<void>,
    opts?: { slot?: S; fallback?: string; onError?: () => void },
  ) => {
    if (activeRef.current.has(key)) return false
    activeRef.current.add(key)
    setActive(new Set(activeRef.current))
    if (opts?.slot) setErr(opts.slot, null)
    try {
      await fn()
      return true
    } catch (err) {
      opts?.onError?.()
      const msg = settingsErrorMessage(err, opts?.fallback)
      if (opts?.slot) {
        hapticNotification('error')
        setErr(opts.slot, msg)
      } else showToast(msg, 'error')
      return false
    } finally {
      activeRef.current.delete(key)
      setActive(new Set(activeRef.current))
    }
  }
  return { isBusy, errs, setErr, run }
}

export function ActionBtn({
  variant = 'outline',
  size = 'sm',
  danger,
  brand,
  className,
  ...rest
}: ButtonProps & { danger?: boolean; brand?: boolean }) {
  return (
    <Button
      type="button"
      variant={brand ? 'default' : variant}
      size={size}
      className={cn(
        size === 'sm' && 'min-h-11 sm:min-h-9',
        danger && variant !== 'destructive' && 'text-destructive',
        brand && BRAND_BTN,
        className,
      )}
      {...rest}
    />
  )
}

export function IconBtn(p: {
  icon: GlyphName
  size?: number
  label: string
  danger?: boolean
  disabled?: boolean
  className?: string
  onClick: () => void
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label={p.label}
      disabled={p.disabled}
      onClick={p.onClick}
      className={cn(
        'h-11 w-11 sm:h-8 sm:w-8',
        p.danger
          ? 'text-destructive hover:text-destructive'
          : 'text-muted-foreground hover:text-foreground',
        p.className,
      )}
    >
      <Glyph name={p.icon} size={p.size ?? 14} />
    </Button>
  )
}

export const ErrorText = ({ error }: { error?: string | null }) =>
  error ? (
    <span role="alert" className="text-xs leading-snug text-destructive">
      {error}
    </span>
  ) : null

export function ChipGroup<T extends string>(p: {
  options: ReadonlyArray<readonly [T, string]>
  value: T
  onChange: (v: T) => void
  className?: string
}) {
  return (
    <div className="flex items-center gap-1.5">
      {p.options.map(([v, lbl]) => (
        <button
          key={v}
          type="button"
          aria-pressed={p.value === v}
          onClick={() => p.onChange(v)}
          className={cn(
            'inline-flex min-h-11 cursor-pointer items-center rounded-full border px-2.5 text-xs font-medium transition-colors sm:min-h-8',
            p.value === v
              ? 'border-transparent bg-primary text-primary-foreground'
              : 'border-border bg-card text-muted-foreground hover:bg-accent hover:text-foreground',
            p.className,
          )}
        >
          {lbl}
        </button>
      ))}
    </div>
  )
}

export function TextField(p: {
  label: string
  value?: string
  onChange?: (v: string) => void
  placeholder?: string
  type?: 'text' | 'password'
  disabled?: boolean
  upper?: boolean
}) {
  return (
    <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
      <span>{p.label}</span>
      <input
        type={p.type ?? 'text'}
        className={INPUT_CLS}
        placeholder={p.placeholder}
        autoCapitalize={p.upper ? 'characters' : 'none'}
        disabled={p.disabled}
        value={p.value}
        onChange={
          p.onChange
            ? (e) => p.onChange!(p.upper ? e.target.value.toUpperCase() : e.target.value)
            : undefined
        }
      />
    </label>
  )
}

export const SettingGroup = (p: { children: ReactNode; className?: string }) => (
  <div
    className={cn(
      'flex flex-col divide-y divide-border overflow-hidden rounded-xl border border-border bg-card',
      p.className,
    )}
  >
    {p.children}
  </div>
)
export const SettingSection = (p: { label: string; children: ReactNode }) => (
  <section className="flex flex-col gap-2">
    <span className="text-xs font-medium text-muted-foreground">{p.label}</span>
    <SettingGroup>{p.children}</SettingGroup>
  </section>
)

export function SettingRow(p: {
  icon?: ReactNode
  title: ReactNode
  subtitle?: ReactNode
  mono?: boolean
  trailing?: ReactNode
  children?: ReactNode
}) {
  const row = (
    <div className="flex min-h-[54px] flex-wrap items-center justify-between gap-x-3 gap-y-2.5 px-3.5 py-3">
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        {p.icon}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span
            className={cn(
              'text-sm leading-snug font-medium text-foreground',
              p.mono && 'truncate font-mono',
            )}
          >
            {p.title}
          </span>
          {p.subtitle ? (
            <span
              className={cn(
                'text-xs leading-snug break-words text-muted-foreground',
                p.mono && 'font-mono tabular-nums',
              )}
            >
              {p.subtitle}
            </span>
          ) : null}
        </div>
      </div>
      {p.trailing ? <div className="flex shrink-0 items-center gap-1.5">{p.trailing}</div> : null}
    </div>
  )
  return p.children ? (
    <div className="flex flex-col">
      {row}
      <div className="flex flex-col gap-3 border-t border-border bg-muted p-3.5">{p.children}</div>
    </div>
  ) : (
    row
  )
}

export function CopyRow(p: {
  label?: string
  value: string
  copyLabel?: string
  onCopy: (v: string, l: string) => void
}) {
  return (
    <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-card px-2.5 py-2">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {p.label ? (
          <span className="text-xs font-medium text-muted-foreground">{p.label}</span>
        ) : null}
        <span className="truncate font-mono text-xs text-foreground">{p.value}</span>
      </div>
      <IconBtn
        icon="copy"
        label={p.copyLabel ?? `Copy ${p.label ?? 'value'}`}
        onClick={() => p.onCopy(p.value, p.label ? `${p.label} copied` : 'Copied')}
      />
    </div>
  )
}

export function DeleteAppDialog(p: {
  app: AppItem
  open: boolean
  onOpenChange: (o: boolean) => void
  adaptive?: boolean
}) {
  const { deleteApp, selectApp, showToast } = useWorkspaceActions()
  const busyRef = useRef(false)
  const [busy, setBusy] = useState(false)
  const confirm = async () => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      await deleteApp(p.app._id)
      p.onOpenChange(false)
      selectApp(null, true)
      showToast(`Deleted ${p.app.name}`, 'neutral')
    } catch {
      showToast('Could not delete app', 'error')
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }
  return (
    <AlertDialog
      open={p.open}
      onOpenChange={(n) => !busy && p.onOpenChange(n)}
      presentation={p.adaptive ? 'adaptive' : undefined}
    >
      <AlertDialogContent aria-label={`Delete ${p.app.name}?`}>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {p.app.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            This permanently removes {p.app.name} and its deployments.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <Button
            variant="destructive"
            size="sm"
            className="min-h-11 sm:min-h-9"
            disabled={busy}
            onClick={() => void confirm()}
          >
            {busy ? 'Deleting…' : 'Delete'}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
