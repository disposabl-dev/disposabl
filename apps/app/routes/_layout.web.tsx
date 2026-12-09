import { Head, Slot } from 'one'

export default function Layout() {
  return (
    <>
      <Head>
        <title>Disposabl</title>
      </Head>
      <Slot />
    </>
  )
}
