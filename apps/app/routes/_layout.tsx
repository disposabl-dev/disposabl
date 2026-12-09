import { Slot } from 'one'
import Shell from '../components/Shell'

export default function Layout() {
  return (
    <Shell>
      <Slot />
    </Shell>
  )
}
