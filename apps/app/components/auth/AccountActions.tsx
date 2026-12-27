import type { EmailAuthApi } from '@disposabl/kit/client/auth'
import { AccountActions as KitAccountActions } from '@disposabl/kit/client/auth/ui/AccountActions'
import { api as backendApi } from '../../../../packages/backend/convex/_generated/api'

export const DELETE_ACCOUNT_DESCRIPTION =
  'Permanently delete your account, app records, and chat history? Active store subscriptions should be canceled in your store settings.'

export function AccountActions({
  api,
  onSignedOut,
}: {
  api: EmailAuthApi
  onSignedOut: () => void
}) {
  return (
    <KitAccountActions
      api={api}
      onSignedOut={onSignedOut}
      confirmDelete="dialog"
      deleteAccount={backendApi.users.deleteAccount}
      deleteDescription={DELETE_ACCOUNT_DESCRIPTION}
    />
  )
}
