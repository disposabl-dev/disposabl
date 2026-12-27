import type { AuthApi, EmailAuthApi } from '@disposabl/kit/client/auth'
import { useAccount } from '@disposabl/kit/client/auth/hooks'
import { AuthAlert } from '@disposabl/kit/client/auth/ui/AccountActions'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
} from '@disposabl/kit/client/ui'
import type { ReactNode } from 'react'
import { api as backendApi } from '../../../../packages/backend/convex/_generated/api'

export function AccountActions({
  api,
  onSignedOut,
}: {
  api: EmailAuthApi
  onSignedOut: () => void
}) {
  const state = useAccount(api as unknown as AuthApi, {
    deleteAccount: backendApi.users.deleteAccount,
  })
  return (
    <div className="flex flex-col gap-2">
      {state.error && !state.confirmingDelete && <AuthAlert>{state.error}</AuthAlert>}
      <SessionActions state={state} onSignedOut={onSignedOut} />
    </div>
  )
}

export function SessionActions({
  state: s,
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
        disabled={s.pending}
        onClick={() => void s.signOut(onSignedOut)}
      >
        {s.pending && !s.deletingAccount ? 'Signing out…' : 'Sign out'}
      </Button>
      {s.canDeleteAccount && (
        <AlertDialog
          open={s.confirmingDelete}
          onOpenChange={(n) => !s.pending && (n ? s.startDeleteAccount() : s.cancelDeleteAccount())}
        >
          <Button
            variant="ghost"
            size="sm"
            className="w-full text-destructive hover:text-destructive"
            disabled={s.pending}
            onClick={s.startDeleteAccount}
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
            {s.deleteAccountError && <AuthAlert>{s.deleteAccountError}</AuthAlert>}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={s.pending} onClick={s.cancelDeleteAccount}>
                Cancel
              </AlertDialogCancel>
              <Button
                variant="destructive"
                disabled={s.pending}
                onClick={() => void s.deleteAccount(onSignedOut)}
              >
                {s.deletingAccount ? 'Deleting…' : 'Delete account'}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  )
}
