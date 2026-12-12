import { Link, One, usePathname, useWindowSize } from 'one'
import { useAuthActions } from '@convex-dev/auth/react'
import { useConvexAuth, useQuery } from 'convex/react'
import type { ReactNode } from 'react'
import { useState } from 'react'
import { useAppUpdates } from '../hooks/useAppUpdates'
import { viewerRef } from '../lib/auth'
import { Icon, Mark } from './Icon'
import { Threads } from './Threads'

function Account() {
  const viewer = useQuery(viewerRef, {})
  const { signOut } = useAuthActions()
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const [confirm, setConfirm] = useState(false)
  if (!confirm)
    return (
      <button
        type="button"
        className="nav-item"
        aria-label="Account"
        onClick={() => setConfirm(true)}
      >
        <Icon name="account" />
        <span className="account-name">{viewer?.name || 'Account'}</span>
      </button>
    )
  return (
    <div className="cluster">
      <button
        type="button"
        className="nav-item"
        disabled={pending}
        aria-label={failed ? 'Retry sign out' : 'Sign out'}
        onClick={() => {
          setPending(true)
          void signOut().catch(() => {
            setPending(false)
            setFailed(true)
          })
        }}
      >
        <Icon name="logout" />
        <span>{failed ? 'Retry' : pending ? 'Signing out…' : 'Sign out'}</span>
      </button>
      <button className="quiet icon" aria-label="Cancel sign out" onClick={() => setConfirm(false)}>
        <Icon name="close" />
      </button>
    </div>
  )
}

const pages = [
  { href: '/', name: 'New', icon: 'new' },
  { href: '/apps', name: 'My apps', icon: 'apps' },
] as const

export function AppFrame({ children }: { children: ReactNode }) {
  const path = usePathname()
  const { isAuthenticated } = useConvexAuth()
  const { width, height } = useWindowSize()
  const { available, updating, applyUpdate } = useAppUpdates()
  const desktop = One.platform === 'macos'
  const split = width >= 660 && height >= 510 && One.platform === 'ios'
  const rail = split || (desktop && width >= 780)
  const isThread = path.startsWith('/threads/')
  const showThreads = !rail && isThread && width >= 980
  return (
    <div className={['frame', One.platform, rail ? 'rail' : '', split ? 'duo' : ''].join(' ')}>
      <header className="toolbar">
        <Link href="/" className="brand" aria-label="Disposabl home">
          <Mark />
          <span>Disposabl</span>
        </Link>
        <nav className="navigation" aria-label="Workspace">
          {pages.map((page) => {
            const active = page.href === '/' ? path === '/' : path.startsWith('/apps')
            if (!rail && page.href === '/' && path === '/') return null
            return (
              <Link
                key={page.href}
                href={page.href}
                className={active ? 'nav-item selected' : 'nav-item'}
                aria-label={page.name}
                aria-current={active ? 'page' : undefined}
              >
                <Icon name={page.icon} />
                <span className="nav-title">{page.name}</span>
              </Link>
            )
          })}
        </nav>
        {rail && (
          <div className="rail-history">{isAuthenticated && isThread && <Threads compact />}</div>
        )}
        {available && (
          <button className="secondary" disabled={updating} onClick={() => void applyUpdate()}>
            {updating ? 'Updating…' : 'Update'}
          </button>
        )}
        {isAuthenticated && <Account />}
      </header>
      <div className="route-content">
        {showThreads && (
          <aside className="thread-pane">
            <Threads compact />
          </aside>
        )}
        <div className="route-slot">{children}</div>
      </div>
    </div>
  )
}
