import { PlansDialog } from './PlansDialog'
import { useWorkspace } from './WorkspaceContext'

export function PlansModal() {
  const { plansModalOpen, setPlansModalOpen, isAuthenticated, onOpenLogin } = useWorkspace()
  return (
    <PlansDialog
      open={plansModalOpen}
      onOpenChange={setPlansModalOpen}
      signedIn={isAuthenticated}
      onOpenLogin={onOpenLogin}
    />
  )
}
