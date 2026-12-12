import '../components/Viewport.web.css'
import { Head, Slot } from 'one'
import Shell from '../components/Shell'

export default function Layout() {
  return (
    <>
      <Head>
        <title>Disposabl</title>
        <meta
          name="viewport"
          content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content"
        />
      </Head>
      <Shell>
        <Slot />
      </Shell>
    </>
  )
}
