import { useState } from 'react'
import { Link, usePathname } from 'one'
import * as UI from 'one/ui'
import { usePaginatedQuery } from 'convex/react'
import { listThreadsRef } from '../lib/chat'

const triggerStyle = {
  border: 0,
  borderRadius: 8,
  minHeight: 36,
  padding: '6px 12px',
  fontFamily: 'inherit',
  fontSize: 14,
  fontWeight: 600,
  lineHeight: '20px',
  color: 'light-dark(oklch(0.145 0 0), oklch(0.985 0 0))',
  backgroundColor: 'light-dark(oklch(0.97 0 0), oklch(0.269 0 0))',
} satisfies One.CSSProperties

const popupStyle = {
  padding: 16,
  paddingBottom: 'calc(16px + env(safe-area-inset-bottom, 0px))',
  color: 'light-dark(oklch(0.145 0 0), oklch(0.985 0 0))',
  backgroundColor: 'light-dark(oklch(1 0 0), oklch(0 0 0))',
} satisfies One.CSSProperties

const newChatRowStyle = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  borderRadius: 8,
  padding: '10px 12px',
  fontSize: 14,
  fontWeight: 600,
  lineHeight: '20px',
  color: 'inherit',
  textDecoration: 'none',
  backgroundColor: 'light-dark(oklch(0.97 0 0), oklch(0.269 0 0))',
} satisfies One.CSSProperties

const threadRowStyle = {
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
  borderRadius: 8,
  padding: '10px 12px',
  color: 'inherit',
  textDecoration: 'none',
} satisfies One.CSSProperties

const threadRowActiveStyle = {
  ...threadRowStyle,
  backgroundColor: 'light-dark(oklch(0.97 0 0), oklch(0.269 0 0))',
} satisfies One.CSSProperties

const threadTitleStyle = {
  fontSize: 14,
  fontWeight: 500,
  lineHeight: '20px',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
} satisfies One.CSSProperties

const threadDateStyle = {
  fontSize: 12,
  lineHeight: '16px',
  color: 'light-dark(oklch(0.556 0 0), oklch(0.708 0 0))',
} satisfies One.CSSProperties

const mutedTextStyle = {
  fontSize: 14,
  lineHeight: '20px',
  color: 'light-dark(oklch(0.556 0 0), oklch(0.708 0 0))',
} satisfies One.CSSProperties

const loadMoreStyle = {
  border: 0,
  borderRadius: 8,
  padding: '6px 12px',
  fontFamily: 'inherit',
  fontSize: 14,
  fontWeight: 600,
  lineHeight: '20px',
  color: 'light-dark(oklch(0.145 0 0), oklch(0.985 0 0))',
  backgroundColor: 'light-dark(oklch(0.97 0 0), oklch(0.269 0 0))',
} satisfies One.CSSProperties

/**
 * Thread list as a one/ui Sheet — the portable form of sandboxer's
 * web sidebar (Radix + matchMedia + cookie state). The sheet presents
 * as a native bottom sheet on phones and as accessible DOM on web,
 * with the same component tree. `listThreads` returns an empty page
 * for signed-out callers, so this is safe to mount unconditionally;
 * signed-out users just see "No chats yet" behind the auth gate.
 */
export function ThreadSheet() {
  const [open, setOpen] = useState(false)
  const pathname = usePathname()
  const {
    results: threads,
    status,
    loadMore,
  } = usePaginatedQuery(listThreadsRef, {}, { initialNumItems: 50 })

  const close = () => setOpen(false)

  return (
    <UI.Sheet.Root open={open} onOpenChange={setOpen}>
      <UI.Sheet.Trigger style={triggerStyle} aria-label="Chats">
        Chats
      </UI.Sheet.Trigger>
      <UI.Sheet.Viewport>
        <UI.Sheet.Popup style={popupStyle}>
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
              width: '100%',
              maxWidth: 480,
              marginLeft: 'auto',
              marginRight: 'auto',
            }}
          >
            <UI.Sheet.Title
              style={{ fontSize: 16, fontWeight: 600, lineHeight: '20px', margin: 0 }}
            >
              Chats
            </UI.Sheet.Title>
            <Link href="/" style={newChatRowStyle} onClick={close}>
              New chat
            </Link>
            {status === 'LoadingFirstPage' ? (
              <div
                role="status"
                style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 12 }}
              >
                <UI.Spinner aria-label="Loading chats" />
                <span style={mutedTextStyle}>Loading chats…</span>
              </div>
            ) : threads.length === 0 ? (
              <p style={{ ...mutedTextStyle, margin: 0, padding: 12 }}>No chats yet</p>
            ) : (
              <UI.Scroll style={{ maxHeight: 420 }}>
                <nav
                  aria-label="Your chats"
                  style={{ display: 'flex', flexDirection: 'column', gap: 2 }}
                >
                  {threads.map((thread) => {
                    const href: `/threads/${string}` = `/threads/${thread._id}`
                    const active = pathname === href
                    return (
                      <Link
                        key={thread._id}
                        href={href}
                        aria-current={active ? 'page' : undefined}
                        style={active ? threadRowActiveStyle : threadRowStyle}
                        onClick={close}
                      >
                        <span style={threadTitleStyle}>{thread.title ?? 'New chat'}</span>
                        <span style={threadDateStyle}>
                          {new Date(thread._creationTime).toLocaleDateString([], {
                            month: 'short',
                            day: 'numeric',
                            year: 'numeric',
                          })}
                        </span>
                      </Link>
                    )
                  })}
                </nav>
              </UI.Scroll>
            )}
            {status === 'CanLoadMore' || status === 'LoadingMore' ? (
              <button
                type="button"
                style={loadMoreStyle}
                disabled={status === 'LoadingMore'}
                onClick={() => loadMore(50)}
              >
                {status === 'LoadingMore' ? 'Loading…' : 'Load more'}
              </button>
            ) : null}
            <UI.Sheet.Close style={loadMoreStyle}>Close</UI.Sheet.Close>
          </div>
        </UI.Sheet.Popup>
      </UI.Sheet.Viewport>
    </UI.Sheet.Root>
  )
}
