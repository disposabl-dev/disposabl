import { api } from '../../../../packages/backend/convex/_generated/api'
import { NativeHomeShell } from '../../components/shell/NativeHomeShell'

export default function TabsLayout() {
  return <NativeHomeShell feedback={api.feedback} />
}
