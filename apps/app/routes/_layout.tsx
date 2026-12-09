import { Slot } from 'one'
import Shell from '../components/shell/Shell'

export default function Layout() {
  return (
    <Shell>
      <Slot />
    </Shell>
  )
}
