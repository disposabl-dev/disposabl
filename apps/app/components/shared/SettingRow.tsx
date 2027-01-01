import { useRef, useState } from 'react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@disposabl/kit/client/ui'
import { copyText, hapticNotification, hapticSelection } from '../../lib/native'
import { settingsErrorMessage } from '../../lib/settingsData'
import type { AppItem } from '../../lib/types'
import { useCanUseLiveConvex } from '../../lib/workspaceData'
import {
  useWorkspaceActions,
  useWorkspaceApps,
  useWorkspaceBilling,
} from '../shell/WorkspaceContext'

export * from './Primitives'

export function useIsLiveApp(app: AppItem) {
  const { isDemo } = useWorkspaceApps()
  const { isAuthenticated } = useWorkspaceBilling()
  const liveConvex = useCanUseLiveConvex()
  return (
    !isDemo &&
    isAuthenticated &&
    liveConvex &&
    !app._id.startsWith('sample_') &&
    !app._id.startsWith('local_')
  )
}

export function useCopyToast() {
  const { showToast } = useWorkspaceActions()
  return (val: string, msg: string) => {
    void copyText(val).then((ok) => {
      if (ok) {
        hapticSelection()
        showToast(msg, 'success')
      } else {
        showToast('Could not copy to clipboard', 'error')
      }
    })
  }
}

export function useBusyTask<S extends string = string>() {
  const { showToast } = useWorkspaceActions()
  const ref = useRef(new Set<string>())
  const [active, setActive] = useState<ReadonlySet<string>>(() => new Set())
  const [errs, setErrs] = useState<Partial<Record<S, string | null>>>({})
  const setErr = (slot: S, msg: string | null) => setErrs((e) => ({ ...e, [slot]: msg }))
  const run = async (
    key: string,
    fn: () => Promise<void>,
    opts?: { slot?: S; fallback?: string; onError?: () => void; exclusive?: boolean },
  ) => {
    if (ref.current.has(key) || (opts?.exclusive && ref.current.size > 0)) return false
    ref.current.add(key)
    setActive(new Set(ref.current))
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
      ref.current.delete(key)
      setActive(new Set(ref.current))
    }
  }
  return { isBusy: (k: string) => active.has(k), anyBusy: active.size > 0, errs, setErr, run }
}

export function DeleteAppDialog(p: {
  app: AppItem
  open: boolean
  onOpenChange: (o: boolean) => void
  adaptive?: boolean
}) {
  const { deleteApp, selectApp, showToast } = useWorkspaceActions()
  const { isBusy, run } = useBusyTask()
  const busy = isBusy('del')
  const del = () =>
    void run(
      'del',
      async () => {
        await deleteApp(p.app._id)
        p.onOpenChange(false)
        selectApp(null, true)
        showToast(`Deleted ${p.app.name}`, 'neutral')
      },
      { fallback: 'Could not delete app' },
    )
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
          <AlertDialogAction
            destructive
            className="min-h-11 rounded-md px-3 text-xs sm:min-h-9"
            disabled={busy}
            onClick={(event) => {
              ;(event as { preventOneHandler?: () => void } | undefined)?.preventOneHandler?.()
              del()
            }}
          >
            {busy ? 'Deleting…' : 'Delete'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
