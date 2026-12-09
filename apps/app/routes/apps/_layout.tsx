import { Slot } from 'one'
import { WorkspaceFrame } from '../../components/workspace/WorkspaceFrame'

export default function AppsLayout() {
  return (
    <WorkspaceFrame>
      <Slot />
    </WorkspaceFrame>
  )
}
