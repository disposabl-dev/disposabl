// Workspace frame for /apps/* and /chat/* route groups: sidebar chrome on
// wide windows (>=900px), mobile top bar below that. Width is read with
// useWindowValues + useCurrent(useDerive(...)) so React only re-renders
// when the breakpoint flips (docs/hooks-useWindowValues.md).
//
// Stub boundaries: apps/drafts are empty until S5/S6 data wiring;
// onBilling routes to /dashboard/billing (S9/S10), onConnections is a
// haptic-only hook until S12/S9, onFeedback opens the S12 feedback sheet.

import { useState, type ReactNode } from 'react'
import { useParams, usePathname, useRouter, useWindowValues } from 'one'
import { useCurrent, useDerive } from 'one/values'
import { pulse } from '../../lib/prefsStorage'
import { FeedbackSheet } from '../feedback/FeedbackSheet'
import { WorkspaceHeader } from './WorkspaceHeader'
import { WorkspaceSidebar, type WorkspaceSection } from './WorkspaceSidebar'

const WIDE_MIN_WIDTH = 900

export function WorkspaceFrame({ children }: { children: ReactNode }) {
  const router = useRouter()
  const pathname = usePathname()
  const params = useParams<{ slug?: string; threadId?: string }>()
  const { width } = useWindowValues()
  const wide = useCurrent(useDerive(() => width.get() >= WIDE_MIN_WIDTH, [width]))
  const [feedbackOpen, setFeedbackOpen] = useState(false)

  const slug = params.slug || undefined
  const section: WorkspaceSection = slug
    ? pathname.endsWith('/chat')
      ? 'chat'
      : pathname.endsWith('/data')
        ? 'data'
        : 'details'
    : null
  const sectionLabel =
    section === 'details'
      ? 'Details'
      : section === 'chat'
        ? 'Chat'
        : section === 'data'
          ? 'Data'
          : pathname.startsWith('/chat')
            ? 'New chat'
            : 'Apps'

  const go = (href: string) => {
    pulse('selection')
    void router.push(href)
  }

  const sidebar = (
    <WorkspaceSidebar
      appName={slug}
      slug={slug}
      section={section}
      apps={[]}
      drafts={[]}
      onOpenApp={(nextSlug) => go(`/apps/${nextSlug}`)}
      onOpenDraft={(threadId) => go(`/chat/${threadId}`)}
      onNewApp={() => go('/chat')}
      onBilling={() => go('/dashboard/billing')}
      onConnections={() => pulse('selection')}
      onFeedback={() => {
        pulse('selection')
        setFeedbackOpen(true)
      }}
    />
  )

  if (wide) {
    return (
      <>
        <div
          style={{
            display: 'flex',
            flexDirection: 'row',
            flex: 1,
            minHeight: 0,
            width: '100%',
          }}
        >
          {sidebar}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              flex: 1,
              minWidth: 0,
              minHeight: 0,
            }}
          >
            <WorkspaceHeader large appName={slug} sectionLabel={sectionLabel} />
            {children}
          </div>
        </div>
        <FeedbackSheet open={feedbackOpen} onOpenChange={setFeedbackOpen} />
      </>
    )
  }

  return (
    <>
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          flex: 1,
          minHeight: 0,
          width: '100%',
          minWidth: 0,
        }}
      >
        <WorkspaceHeader
          large={false}
          appName={slug ?? sectionLabel}
          showBack={Boolean(slug) || pathname.startsWith('/chat/')}
        />
        {children}
      </div>
      <FeedbackSheet open={feedbackOpen} onOpenChange={setFeedbackOpen} />
    </>
  )
}
