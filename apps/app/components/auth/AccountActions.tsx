import type { AuthApi, EmailAuthApi } from '@disposabl/kit/client/auth'
import { useAccount } from '@disposabl/kit/client/auth/hooks'
import type { ReactNode } from 'react'
import { api as backendApi } from '../../../../packages/backend/convex/_generated/api'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../ui/alert-dialog'
import { Button } from '../ui/button'

export function AccountActions({
  api,
  onSignedOut,
}: {
  api: EmailAuthApi
  onSignedOut: () => void
}) {
  const state = useAccount(api as unknown as AuthApi, {
    deleteAccount: backendApi.v2.users.deleteAccount,
  })
  return (
    <div className="flex flex-col gap-2">
      {state.error && !state.confirmingDelete && (
        <p
          role="alert"
          className="m-0 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          {state.error}
        </p>
      )}
      <SessionActions state={state} onSignedOut={onSignedOut} />
    </div>
  )
}

export function SessionActions({
  state,
  onSignedOut,
  children,
}: {
  state: ReturnType<typeof useAccount>
  onSignedOut?: () => void
  children?: ReactNode
}) {
  return (
    <div className="flex flex-col gap-2.5">
      {children}
      <Button
        variant="outline"
        size="lg"
        className="w-full"
        disabled={state.pending}
        onClick={() => void state.signOut(onSignedOut)}
      >
        {state.pending && !state.deletingAccount ? 'Signing out…' : 'Sign out'}
      </Button>
      {state.canDeleteAccount && (
        <AlertDialog
          open={state.confirmingDelete}
          onOpenChange={(next) => {
            if (!state.pending) {
              if (next) state.startDeleteAccount()
              else state.cancelDeleteAccount()
            }
          }}
        >
          <Button
            variant="ghost"
            size="sm"
            className="w-full text-destructive hover:text-destructive"
            disabled={state.pending}
            onClick={state.startDeleteAccount}
          >
            Delete account
          </Button>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete account?</AlertDialogTitle>
              <AlertDialogDescription>
                Permanently delete your account, app records, and chat history? Active store
                subscriptions should be canceled in your store settings.
              </AlertDialogDescription>
            </AlertDialogHeader>
            {state.deleteAccountError ? (
              <p
                role="alert"
                className="m-0 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs text-destructive"
              >
                {state.deleteAccountError}
              </p>
            ) : null}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={state.pending} onClick={state.cancelDeleteAccount}>
                Cancel
              </AlertDialogCancel>
              <Button
                variant="destructive"
                disabled={state.pending}
                onClick={() => void state.deleteAccount(onSignedOut)}
              >
                {state.deletingAccount ? 'Deleting…' : 'Delete account'}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  )
}
