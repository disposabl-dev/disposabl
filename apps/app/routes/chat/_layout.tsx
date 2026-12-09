import { Slot } from 'one'
import { WorkspaceFrame } from '../../components/workspace/WorkspaceFrame'

export default function ChatLayout() {
  return (
    <WorkspaceFrame>
      <Slot />
    </WorkspaceFrame>
  )
}
