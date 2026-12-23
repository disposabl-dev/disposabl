import {
  AlertDialog,
  Banner,
  Button,
  EmptyState,
  GroupedList,
  ListRow,
  ModalClose,
} from '@disposabl/kit/client/ui'
import { useMutation, useQuery } from 'convex/react'
import { Dialog, SafeArea, Scroll } from 'one/ui'
import { useMemo, useState } from 'react'
import { api } from '../../../../packages/backend/convex/_generated/api'
import type { Id } from '../../../../packages/backend/convex/_generated/dataModel'
import { buildShareUrl } from '../../lib/appDistribution'
import { copyText, hapticNotification, hapticSelection } from '../../lib/native'
import { getShareOrigin } from '../../lib/urlSync'
import { formatRelativeTime, type AppItem } from '../../lib/types'
import { canUseLiveConvex } from '../../lib/workspaceData'
import { DisposablInlineLoader } from '../design/Brand'
import { Glyph } from '../design/Icons'
import { useWorkspace } from '../shell/WorkspaceContext'

function ShareSheetFrame({
  open,
  onOpenChange,
  app,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  app: AppItem
  children: React.ReactNode
}) {
  return (
    <Dialog.Root open={open} presentation="adaptive" onOpenChange={onOpenChange}>
      <Dialog.Viewport>
        <Dialog.Backdrop className="ds-dialog-backdrop" />
        <Dialog.Popup
          className="ds-dialog-popup"
          aria-label={`Share ${app.name}`}
          style={{
            maxWidth: 480,
            maxHeight: '84vh',
            padding: 0,
            gap: 0,
            overflow: 'hidden',
          }}
        >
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
              <div className="ds-col" style={{ minWidth: 0, gap: 2 }}>
                <Dialog.Title className="ds-modal-title">Share app</Dialog.Title>
                <span
                  className="ds-truncate"
                  style={{ fontSize: 12.5, color: 'var(--ds-ink-muted)' }}
                >
                  {app.name} · Read-only
                </span>
              </div>
              <ModalClose onClose={() => onOpenChange(false)} label="Close share" />
            </div>

            <Scroll style={{ flex: 1, minHeight: 0 }}>
              <div className="ds-col" style={{ padding: '0 20px 20px', gap: 16 }}>
                {children}
              </div>
            </Scroll>
          </SafeArea.View>
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Root>
  )
}

function LiveShareAppModal({
  open,
  onOpenChange,
  app,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  app: AppItem
}) {
  const { showToast } = useWorkspace()
  const appId = app._id as Id<'apps'>
  const info = useQuery(api.apps.sharing.getShareInfo, open ? { appId } : 'skip')
  const ensureLink = useMutation(api.apps.sharing.ensureLink)
  const revokeLink = useMutation(api.apps.sharing.revokeLink)
  const removeMember = useMutation(api.apps.sharing.removeMember)
  const [busy, setBusy] = useState<string | null>(null)
  const [revokeConfirmOpen, setRevokeConfirmOpen] = useState(false)
  const [copied, setCopied] = useState(false)

  const shareUrl = useMemo(
    () => (info?.shareToken ? buildShareUrl(info.shareToken, getShareOrigin()) : null),
    [info?.shareToken],
  )

  const handleCreateOrCopy = async () => {
    if (busy) return
    setBusy('link')
    try {
      const token = info?.shareToken ?? (await ensureLink({ appId })).shareToken
      const url = buildShareUrl(token, getShareOrigin())
      await copyText(url)
      hapticSelection()
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
      showToast('Share link copied', 'success')
    } catch {
      showToast('Could not create share link', 'error')
    } finally {
      setBusy(null)
    }
  }

  const handleRevoke = async () => {
    if (busy) return
    setBusy('revoke')
    try {
      await revokeLink({ appId })
      hapticNotification('warning')
      setRevokeConfirmOpen(false)
      showToast('Share link revoked', 'neutral')
    } catch {
      showToast('Could not revoke link', 'error')
    } finally {
      setBusy(null)
    }
  }

  const handleRemoveMember = async (memberId: Id<'appMembers'>, label: string) => {
    if (busy) return
    setBusy(String(memberId))
    try {
      await removeMember({ appId, memberId })
      hapticSelection()
      showToast(`Removed ${label}`, 'neutral')
    } catch {
      showToast('Could not remove member', 'error')
    } finally {
      setBusy(null)
    }
  }

  return (
    <>
      <ShareSheetFrame open={open} onOpenChange={onOpenChange} app={app}>
        <Banner
          tone="neutral"
          title="Group invite link"
          description="Anyone with this link must sign in to view and download builds. Links never expire until revoked."
          icon={<Glyph name="lock" size={15} color="var(--ds-ink-secondary)" />}
        />

        {info === undefined ? (
          <div className="ds-row" style={{ gap: 8, paddingBlock: 12 }}>
            <DisposablInlineLoader />
            <span style={{ fontSize: 13, color: 'var(--ds-ink-muted)' }}>Loading share link…</span>
          </div>
        ) : shareUrl ? (
          <div className="ds-col" style={{ gap: 10 }}>
            <div
              className="ds-row"
              style={{
                gap: 8,
                padding: '10px 12px',
                borderRadius: 12,
                border: '1px solid var(--ds-border)',
                backgroundColor: 'var(--ds-surface)',
              }}
            >
              <span
                className="ds-truncate ds-mono"
                style={{ flex: 1, minWidth: 0, fontSize: 12, color: 'var(--ds-ink-secondary)' }}
              >
                {shareUrl}
              </span>
              <Button
                variant="primary"
                size="sm"
                loading={busy === 'link'}
                onClick={() => void handleCreateOrCopy()}
              >
                {copied ? 'Copied' : 'Copy link'}
              </Button>
            </div>
            <div className="ds-row" style={{ justifyContent: 'flex-end' }}>
              <Button
                variant="destructive"
                size="sm"
                disabled={busy !== null}
                onClick={() => setRevokeConfirmOpen(true)}
              >
                Revoke link
              </Button>
            </div>
          </div>
        ) : (
          <Button
            variant="primary"
            size="md"
            loading={busy === 'link'}
            onClick={() => void handleCreateOrCopy()}
          >
            Create share link
          </Button>
        )}

        <div className="ds-col" style={{ gap: 8 }}>
          <div className="ds-row-between">
            <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--ds-ink)' }}>
              People with access
            </span>
            {info?.members.length ? (
              <span className="ds-tabular" style={{ fontSize: 12, color: 'var(--ds-ink-muted)' }}>
                {info.members.length}
              </span>
            ) : null}
          </div>

          {info === undefined || info === null ? null : info.members.length === 0 ? (
            <EmptyState
              title="No one has joined yet"
              description="Share the link above to give people read-only access."
            />
          ) : (
            <GroupedList>
              {info.members.map((member) => (
                <ListRow
                  key={member._id}
                  title={member.label}
                  subtitle={`Joined ${formatRelativeTime(member.joinedAt)}`}
                  trailing={
                    <Button
                      variant="ghost"
                      size="sm"
                      loading={busy === String(member._id)}
                      onClick={() => void handleRemoveMember(member._id, member.label)}
                    >
                      Remove
                    </Button>
                  }
                />
              ))}
            </GroupedList>
          )}
        </div>
      </ShareSheetFrame>

      <AlertDialog
        open={revokeConfirmOpen}
        onOpenChange={setRevokeConfirmOpen}
        title="Revoke share link?"
        description="The current link stops working for new people. Existing members keep access until you remove them."
        confirmLabel="Revoke link"
        destructive
        loading={busy === 'revoke'}
        onConfirm={() => void handleRevoke()}
      />
    </>
  )
}

function DemoShareAppModal({
  open,
  onOpenChange,
  app,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  app: AppItem
}) {
  const { showToast } = useWorkspace()
  const [token, setToken] = useState<string | null>('demoShareToken9876543210')
  const [members, setMembers] = useState<Array<{ id: string; label: string; joinedAt: number }>>([
    { id: 'm1', label: 'alex@example.com', joinedAt: Date.now() - 86_400_000 },
  ])
  const shareUrl = token ? buildShareUrl(token, getShareOrigin()) : null

  return (
    <ShareSheetFrame open={open} onOpenChange={onOpenChange} app={app}>
      <Banner
        tone="neutral"
        title="Group invite link"
        description="Anyone with this link must sign in to view and download builds. Links never expire until revoked."
        icon={<Glyph name="lock" size={15} color="var(--ds-ink-secondary)" />}
      />

      {shareUrl ? (
        <div className="ds-col" style={{ gap: 10 }}>
          <div
            className="ds-row"
            style={{
              gap: 8,
              padding: '10px 12px',
              borderRadius: 12,
              border: '1px solid var(--ds-border)',
              backgroundColor: 'var(--ds-surface)',
            }}
          >
            <span
              className="ds-truncate ds-mono"
              style={{ flex: 1, minWidth: 0, fontSize: 12, color: 'var(--ds-ink-secondary)' }}
            >
              {shareUrl}
            </span>
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                void copyText(shareUrl)
                showToast('Share link copied', 'success')
              }}
            >
              Copy link
            </Button>
          </div>
          <div className="ds-row" style={{ justifyContent: 'flex-end' }}>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => {
                setToken(null)
                showToast('Share link revoked', 'neutral')
              }}
            >
              Revoke link
            </Button>
          </div>
        </div>
      ) : (
        <Button variant="primary" size="md" onClick={() => setToken('demoShareTokenNext123456')}>
          Create share link
        </Button>
      )}

      <div className="ds-col" style={{ gap: 8 }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--ds-ink)' }}>
          People with access
        </span>
        {members.length === 0 ? (
          <EmptyState
            title="No one has joined yet"
            description="Share the link above to give people read-only access."
          />
        ) : (
          <GroupedList>
            {members.map((member) => (
              <ListRow
                key={member.id}
                title={member.label}
                subtitle={`Joined ${formatRelativeTime(member.joinedAt)}`}
                trailing={
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setMembers((prev) => prev.filter((m) => m.id !== member.id))}
                  >
                    Remove
                  </Button>
                }
              />
            ))}
          </GroupedList>
        )}
      </div>
    </ShareSheetFrame>
  )
}

export function ShareAppModal(props: {
  open: boolean
  onOpenChange: (open: boolean) => void
  app: AppItem
}) {
  const { isDemo } = useWorkspace()
  if (!props.open) return null
  if (isDemo || !canUseLiveConvex()) return <DemoShareAppModal {...props} />
  return <LiveShareAppModal {...props} />
}
