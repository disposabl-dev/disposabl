import { Head, Slot } from 'one'
import Shell from '../components/Shell'

export default function Layout() {
  return (
    <>
      <Head>
        <title>Disposabl</title>
      </Head>
      <Shell>
        <Slot />
      </Shell>
    </>
  )
}
