import { useMutation, useQuery } from 'convex/react'
import { Button as OneButton, Input } from 'one/ui'
import { useEffect, useMemo, useState } from 'react'
import { Button } from '@disposabl/kit/client/ui'
import { cn } from '@disposabl/kit/client/ui/utils'
import { api } from '../../../../packages/backend/convex/_generated/api'
import type { Id } from '../../../../packages/backend/convex/_generated/dataModel'
import { hapticSelection } from '../../lib/native'
import type { AppItem, AppMemberRole, AppVisibility } from '../../lib/types'
import { appShareUrl } from '../../lib/urlSync'
import { Glyph } from '../design/Icons'
import { ModalShell, type AppModalProps } from '../shared/ModalShell'
import {
  AlertBox,
  CopyRow,
  IconBtn,
  radioDotCls,
  useBusyTask,
  useCopyToast,
  useIsLiveApp,
} from '../shared/SettingRow'
import { useWorkspaceActions } from '../shell/WorkspaceContext'
import { Segmented } from '../ui/segmented'

const VIS: ReadonlyArray<readonly [AppVisibility, string, string, string]> = [
  ['private', 'Private', 'Only you and people you invite', 'App set to private'],
  ['unlisted', 'Unlisted', 'Anyone with this link can view', 'Unlisted link enabled'],
  ['public', 'Public', 'Listed on Showcase and open to everyone', 'Listed on Showcase'],
]

function LiveShareBody({ app }: { app: AppItem }) {
  const { updateAppVisibility, showToast } = useWorkspaceActions()
  const copy = useCopyToast()
  const { isBusy, errs, run } = useBusyTask<'main'>()
  const appId = app._id as Id<'apps'>
  const members = useQuery(api.apps.index.listMembers, { appId })
  const invite = useMutation(api.apps.index.inviteMember)
  const remove = useMutation(api.apps.index.removeMember)
  const [vis, setVis] = useState<AppVisibility>(app.visibility)
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<AppMemberRole>('read')

  useEffect(() => setVis(app.visibility), [app.visibility])
  const shareUrl = useMemo(() => appShareUrl(app._id), [app._id])

  return (
    <div className="flex flex-col gap-5">
      {errs.main ? <AlertBox>{errs.main}</AlertBox> : null}

      <section aria-label="App visibility" className="flex flex-col gap-2">
        <span className="text-xs font-semibold text-foreground">Visibility</span>
        <div
          role="radiogroup"
          aria-label="App visibility"
          className="flex flex-col border-t border-border"
        >
          {VIS.map(([val, lbl, desc, toast]) => {
            const on = vis === val
            return (
              <OneButton
                key={val}
                role="radio"
                aria-checked={on}
                disabled={isBusy('vis')}
                data-selected={on ? 'true' : undefined}
                onClick={() => {
                  if (isBusy('vis') || val === vis) return
                  const prev = vis
                  void run(
                    'vis',
                    async () => {
                      hapticSelection()
                      setVis(val)
                      await updateAppVisibility(app._id, val)
                      showToast(toast, 'success')
                    },
                    {
                      slot: 'main',
                      fallback: 'Could not update visibility.',
                      onError: () => setVis(prev),
                    },
                  )
                }}
                className={cn(
                  'flex min-h-[52px] w-full cursor-pointer items-center gap-3 border-0 border-b border-border px-2 py-3 text-left hover:bg-accent disabled:opacity-50 data-[disabled]:opacity-50',
                  on ? 'bg-muted' : 'bg-transparent',
                )}
              >
                <span aria-hidden="true" className={radioDotCls(on)} />
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="text-sm font-medium text-foreground">{lbl}</span>
                  <span className="text-xs text-muted-foreground">{desc}</span>
                </div>
              </OneButton>
            )
          })}
        </div>
      </section>

      <section aria-label="App link" className="flex flex-col gap-2">
        <span className="text-xs font-semibold text-foreground">App link</span>
        <CopyRow
          value={shareUrl}
          copyLabel="Copy app link"
          onCopy={(v) => copy(v, 'Link copied')}
        />
      </section>

      <section aria-label="Invite people" className="flex flex-col gap-2.5">
        <div className="flex flex-col gap-0.5">
          <span className="text-xs font-semibold text-foreground">Invite people</span>
          <span className="text-xs text-muted-foreground">
            Read only shows the app and downloads. Write adds previews and deployments.
          </span>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const clean = email.trim()
            if (!clean) return
            void run(
              'inv',
              async () => {
                hapticSelection()
                await invite({ appId, email: clean, role })
                setEmail('')
                showToast(`Invited ${clean}`, 'success')
              },
              { slot: 'main', fallback: 'Could not send invite.' },
            )
          }}
          className="flex flex-col gap-2"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="email"
              required
              aria-label="Email address"
              placeholder="name@example.com"
              value={email}
              onValueChange={setEmail}
              disabled={isBusy('inv')}
              className="min-h-11 min-w-0 flex-[1_1_200px] rounded-lg border border-input bg-card px-3 text-sm text-foreground placeholder:text-muted-foreground focus:border-foreground focus:outline-none disabled:opacity-50"
            />
            <Button
              type="submit"
              className="min-h-11 px-4 sm:min-h-11"
              disabled={isBusy('inv') || !email.trim()}
            >
              {isBusy('inv') ? 'Inviting…' : 'Invite'}
            </Button>
          </div>
          <Segmented
            aria-label="Invite permission"
            value={role}
            options={[
              { value: 'read', label: 'Read only' },
              { value: 'write', label: 'Write' },
            ]}
            onChange={setRole}
          />
        </form>
        {members === undefined ? (
          <span className="py-2 text-xs text-muted-foreground">Loading people…</span>
        ) : members.length > 0 ? (
          <div className="flex flex-col border-t border-border">
            {members.map((m) => (
              <div
                key={String(m.memberId)}
                className="flex items-center justify-between gap-3 border-b border-border px-1 py-2.5"
              >
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="truncate text-sm font-medium text-foreground">{m.email}</span>
                  <span className="text-xs text-muted-foreground">
                    {m.role === 'write' ? 'Write · Previews & deployments' : 'Read only'}
                  </span>
                </div>
                <IconBtn
                  icon="close"
                  label={`Remove ${m.email}`}
                  disabled={isBusy(`rm:${m.memberId}`)}
                  onClick={() =>
                    void run(
                      `rm:${m.memberId}`,
                      async () => {
                        hapticSelection()
                        await remove({ appId, memberId: m.memberId })
                        showToast(`Removed ${m.email}`, 'neutral')
                      },
                      { slot: 'main', fallback: 'Could not remove member.' },
                    )
                  }
                />
              </div>
            ))}
          </div>
        ) : null}
      </section>
    </div>
  )
}

export function ShareAppModal(p: AppModalProps) {
  const live = useIsLiveApp(p.app)
  return (
    <ModalShell
      open={p.open}
      onOpenChange={p.onOpenChange}
      ariaLabel={`Share ${p.app.name}`}
      title="Share"
      subtitle={p.app.name}
      leading={<Glyph name="share" size={16} color="var(--muted-foreground)" />}
      closeLabel="Close share dialog"
      size="sm"
      scrollable
    >
      {live ? (
        <LiveShareBody app={p.app} />
      ) : (
        <span className="text-sm text-muted-foreground">
          Sign in to change app visibility and invite collaborators.
        </span>
      )}
    </ModalShell>
  )
}
