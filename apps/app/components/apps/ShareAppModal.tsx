import { useMutation, useQuery } from 'convex/react'
import { Dialog, SafeArea, Scroll } from 'one/ui'
import { useEffect, useMemo, useState } from 'react'
import { api } from '../../../../packages/backend/convex/_generated/api'
import type { Id } from '../../../../packages/backend/convex/_generated/dataModel'
import { copyText, hapticSelection } from '../../lib/native'
import type { AppItem, AppMemberItem, AppMemberRole, AppVisibility } from '../../lib/types'
import { appShareUrl } from '../../lib/urlSync'
import { canUseLiveConvex } from '../../lib/workspaceData'
import { Glyph } from '../design/Icons'
import { useWorkspace } from '../shell/WorkspaceContext'
import { ModalClose } from '../ui/modal-close'
import { Segmented } from '../ui/segmented'

const VISIBILITY_OPTIONS: ReadonlyArray<{
  value: AppVisibility
  label: string
  description: string
}> = [
  { value: 'private', label: 'Private', description: 'Only you and people you invite' },
  { value: 'unlisted', label: 'Unlisted', description: 'Anyone with this link can view' },
  { value: 'public', label: 'Public', description: 'Listed on Showcase and open to everyone' },
]

function errorText(err: unknown, fallback: string): string {
  if (err && typeof err === 'object' && 'data' in err && typeof err.data === 'string' && err.data) {
    return err.data
  }
  if (err instanceof Error && err.message) {
    return err.message.replace(/^Uncaught ConvexError:\s*/i, '').trim() || fallback
  }
  return fallback
}

function ShareAppModalContent({
  app,
  members,
  membersLoading,
  onInvite,
  onRemove,
  onChangeVisibility,
  onClose,
}: {
  app: AppItem
  members: readonly AppMemberItem[]
  membersLoading: boolean
  onInvite: (email: string, role: AppMemberRole) => Promise<void>
  onRemove: (memberId: string) => Promise<void>
  onChangeVisibility: (visibility: AppVisibility) => Promise<void>
  onClose: () => void
}) {
  const { showToast } = useWorkspace()
  const [visibility, setVisibility] = useState<AppVisibility>(app.visibility ?? 'private')
  const [savingVisibility, setSavingVisibility] = useState(false)
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<AppMemberRole>('read')
  const [inviting, setInviting] = useState(false)
  const [removingId, setRemovingId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (app.visibility) setVisibility(app.visibility)
  }, [app.visibility])

  const currentVisibility = visibility
  const shareUrl = useMemo(() => appShareUrl(app._id), [app._id])

  const handleVisibilitySelect = async (next: AppVisibility) => {
    if (savingVisibility || next === currentVisibility) return
    hapticSelection()
    const previous = currentVisibility
    setError(null)
    setVisibility(next)
    setSavingVisibility(true)
    try {
      await onChangeVisibility(next)
      showToast(
        next === 'public'
          ? 'Listed on Showcase'
          : next === 'unlisted'
            ? 'Unlisted link enabled'
            : 'App set to private',
        'success',
      )
    } catch (err) {
      setVisibility(previous)
      setError(errorText(err, 'Could not update visibility.'))
    } finally {
      setSavingVisibility(false)
    }
  }

  const handleInviteSubmit = async (e: { preventDefault: () => void }) => {
    e.preventDefault()
    const clean = email.trim()
    if (!clean || inviting) return
    hapticSelection()
    setError(null)
    setInviting(true)
    try {
      await onInvite(clean, role)
      setEmail('')
      showToast(`Invited ${clean}`, 'success')
    } catch (err) {
      setError(errorText(err, 'Could not send invite.'))
    } finally {
      setInviting(false)
    }
  }

  const handleRemove = async (member: AppMemberItem) => {
    if (removingId) return
    hapticSelection()
    setError(null)
    setRemovingId(member.memberId)
    try {
      await onRemove(member.memberId)
      showToast(`Removed ${member.email}`, 'neutral')
    } catch (err) {
      setError(errorText(err, 'Could not remove member.'))
    } finally {
      setRemovingId(null)
    }
  }

  const handleCopyLink = async () => {
    hapticSelection()
    await copyText(shareUrl)
    showToast('Link copied', 'success')
  }

  return (
    <SafeArea.View
      edges={['left', 'right', 'bottom']}
      style={{
        flex: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}
    >
      <div className="ds-row-between" style={{ padding: '16px 20px 12px', flexShrink: 0 }}>
        <div className="ds-row" style={{ gap: 8, minWidth: 0 }}>
          <Glyph name="share" size={16} color="var(--ds-ink-secondary)" />
          <div className="ds-col" style={{ minWidth: 0, gap: 2 }}>
            <Dialog.Title className="ds-modal-title">Share</Dialog.Title>
            <span
              className="ds-truncate"
              style={{ fontSize: 12, color: 'var(--ds-ink-muted)', maxWidth: 260 }}
            >
              {app.name}
            </span>
          </div>
        </div>
        <ModalClose onClose={onClose} label="Close share dialog" />
      </div>

      <Scroll style={{ flex: 1, minHeight: 0 }} keyboardDismissMode="interactive">
        <div className="ds-col" style={{ padding: '0 20px 24px', gap: 20 }}>
          {error ? (
            <div role="alert" className="ds-modal-alert">
              {error}
            </div>
          ) : null}

          <section aria-label="App visibility" className="ds-col" style={{ gap: 8 }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--ds-ink)' }}>
              Visibility
            </span>
            <div role="radiogroup" aria-label="App visibility" className="ds-row-list">
              {VISIBILITY_OPTIONS.map((opt) => {
                const selected = currentVisibility === opt.value
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={savingVisibility}
                    className="ds-btn ds-share-option"
                    data-selected={selected ? 'true' : undefined}
                    onClick={() => void handleVisibilitySelect(opt.value)}
                  >
                    <span
                      className={`ds-radio-dot${selected ? ' is-checked' : ''}`}
                      aria-hidden="true"
                    />
                    <div className="ds-col" style={{ gap: 2, minWidth: 0, flex: 1 }}>
                      <span style={{ fontSize: 14, fontWeight: 500, color: 'var(--ds-ink)' }}>
                        {opt.label}
                      </span>
                      <span style={{ fontSize: 12, color: 'var(--ds-ink-muted)' }}>
                        {opt.description}
                      </span>
                    </div>
                  </button>
                )
              })}
            </div>
          </section>

          <section aria-label="App link" className="ds-col" style={{ gap: 8 }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--ds-ink)' }}>App link</span>
            <div className="ds-share-link-row">
              <span
                className="ds-mono ds-truncate"
                style={{ fontSize: 12, color: 'var(--ds-ink-secondary)', flex: 1, minWidth: 0 }}
              >
                {shareUrl}
              </span>
              <button
                type="button"
                className="ds-btn ds-secondary-pill"
                aria-label="Copy app link"
                onClick={() => void handleCopyLink()}
                style={{ minHeight: 44, padding: '0 14px', flexShrink: 0 }}
              >
                <Glyph name="copy" size={13} />
                <span>Copy</span>
              </button>
            </div>
          </section>

          <section aria-label="Invite people" className="ds-col" style={{ gap: 10 }}>
            <div className="ds-col" style={{ gap: 2 }}>
              <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--ds-ink)' }}>
                Invite people
              </span>
              <span style={{ fontSize: 12, color: 'var(--ds-ink-muted)' }}>
                Read only shows the app and downloads. Write adds previews and deployments.
              </span>
            </div>

            <form
              onSubmit={(e) => void handleInviteSubmit(e)}
              className="ds-col"
              style={{ gap: 8 }}
            >
              <div className="ds-row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <input
                  type="email"
                  required
                  aria-label="Email address"
                  placeholder="name@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={inviting}
                  className="ds-share-email-input"
                />
                <button
                  type="submit"
                  className="ds-btn ds-primary-pill"
                  disabled={inviting || !email.trim()}
                  style={{ minHeight: 44, padding: '0 18px' }}
                >
                  {inviting ? 'Inviting…' : 'Invite'}
                </button>
              </div>
              <Segmented
                aria-label="Invite permission"
                value={role}
                options={[
                  { value: 'read', label: 'Read only' },
                  { value: 'write', label: 'Write' },
                ]}
                onChange={(next) => setRole(next)}
              />
            </form>

            {membersLoading ? (
              <span style={{ fontSize: 12, color: 'var(--ds-ink-muted)', paddingBlock: 8 }}>
                Loading people…
              </span>
            ) : members.length > 0 ? (
              <div className="ds-row-list">
                {members.map((m) => (
                  <div key={m.memberId} className="ds-share-member-row">
                    <div className="ds-col" style={{ minWidth: 0, flex: 1, gap: 2 }}>
                      <span
                        className="ds-truncate"
                        style={{ fontSize: 13.5, fontWeight: 500, color: 'var(--ds-ink)' }}
                      >
                        {m.email}
                      </span>
                      <span style={{ fontSize: 12, color: 'var(--ds-ink-muted)' }}>
                        {m.role === 'write' ? 'Write · Previews & deployments' : 'Read only'}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="ds-btn ds-ghost-icon"
                      aria-label={`Remove ${m.email}`}
                      disabled={removingId === m.memberId}
                      onClick={() => void handleRemove(m)}
                      style={{ width: 44, height: 44, minWidth: 44, minHeight: 44 }}
                    >
                      <Glyph name="close" size={14} />
                    </button>
                  </div>
                ))}
              </div>
            ) : null}
          </section>
        </div>
      </Scroll>
    </SafeArea.View>
  )
}

function LiveShareAppModalBody({ app, onClose }: { app: AppItem; onClose: () => void }) {
  const { updateAppVisibility } = useWorkspace()
  const appId = app._id as Id<'v2Apps'>
  const rawMembers = useQuery(api.v2.apps.index.listMembers, { appId })
  const inviteMutation = useMutation(api.v2.apps.index.inviteMember)
  const removeMutation = useMutation(api.v2.apps.index.removeMember)

  const members: AppMemberItem[] = useMemo(
    () =>
      (rawMembers ?? []).map((m) => ({
        memberId: String(m.memberId),
        appId: String(m.appId),
        email: m.email,
        role: m.role,
        invitedAt: m.invitedAt,
      })),
    [rawMembers],
  )

  return (
    <ShareAppModalContent
      app={app}
      members={members}
      membersLoading={rawMembers === undefined}
      onInvite={async (email, role) => {
        await inviteMutation({ appId, email, role })
      }}
      onRemove={async (memberId) => {
        await removeMutation({ appId, memberId: memberId as Id<'v2AppMembers'> })
      }}
      onChangeVisibility={(visibility) => updateAppVisibility(app._id, visibility)}
      onClose={onClose}
    />
  )
}

function DemoShareAppModalBody({ app, onClose }: { app: AppItem; onClose: () => void }) {
  const [members, setMembers] = useState<AppMemberItem[]>([])
  return (
    <ShareAppModalContent
      app={app}
      members={members}
      membersLoading={false}
      onInvite={async (email, role) => {
        const clean = email.trim().toLowerCase()
        setMembers((prev) => {
          const rest = prev.filter((m) => m.email !== clean)
          return [
            {
              memberId: `demo_${clean}`,
              appId: app._id,
              email: clean,
              role,
              invitedAt: Date.now(),
            },
            ...rest,
          ]
        })
      }}
      onRemove={async (memberId) => {
        setMembers((prev) => prev.filter((m) => m.memberId !== memberId))
      }}
      onChangeVisibility={async () => {}}
      onClose={onClose}
    />
  )
}

export function ShareAppModal({
  open,
  onOpenChange,
  app,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  app: AppItem
}) {
  const { isDemo, isAuthenticated } = useWorkspace()
  const isLive =
    !isDemo &&
    isAuthenticated &&
    canUseLiveConvex() &&
    Boolean(app.isV2) &&
    !app._id.startsWith('sample_') &&
    !app._id.startsWith('local_')

  return (
    <Dialog.Root open={open} presentation="adaptive" onOpenChange={onOpenChange}>
      <Dialog.Viewport>
        <Dialog.Backdrop className="ds-dialog-backdrop" />
        <Dialog.Popup
          className="ds-dialog-popup"
          aria-label={`Share ${app.name}`}
          style={{
            maxWidth: 480,
            maxHeight: '86vh',
            padding: 0,
            gap: 0,
            overflow: 'hidden',
          }}
        >
          {isLive ? (
            <LiveShareAppModalBody app={app} onClose={() => onOpenChange(false)} />
          ) : (
            <DemoShareAppModalBody app={app} onClose={() => onOpenChange(false)} />
          )}
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Root>
  )
}
