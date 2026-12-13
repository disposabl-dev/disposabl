import './theme.css'
import { AppLogo } from '@disposabl/kit/client/logo'
import type { ReactNode } from 'react'
import project from '../../../disposabl.json'

export default function Home({ actions }: { actions?: ReactNode }) {
  return (
    <main className="home">
      <AppLogo size={72} />
      <h1>{project.name}</h1>
      <p>
        Edit <code>Home.tsx</code> to get started.
      </p>
      {actions}
    </main>
  )
}
