import type { EmailAuthApi } from '@disposabl/kit/client/auth'
import {
  useAppScheme,
  useExternalLegal,
  type SchemeSetting,
} from '@disposabl/kit/client/auth/hooks'
import type { FeedbackApi } from '@disposabl/kit/client/feedback'
import { usePaymentStatus } from '@disposabl/kit/client/payments'
import { useQuery } from 'convex/react'
import { One, platform, useWindowSize } from 'one'
import { Button as OneButton, Scroll } from 'one/ui'
import { Children, Fragment, useEffect, useState, type ReactNode } from 'react'
import { plans, topups } from '../../../../payments'
import { paymentsEnabled, project } from '../../lib/features'
import {
  getMobileSettingsItem,
  subscribeMobileSettingsItem,
} from '../../lib/mobileSettingsRegistry'
import { hapticSelection } from '../../lib/native'
import { AccountActions } from '../auth/AccountActions'
import { DisposablMark } from '../design/Brand'
import { FeedbackForm } from '../FeedbackDialog'
import { PaymentsPanel } from '../payments/PaymentsPanel'
import { BRAND_BTN } from '../shared/SettingRow'
import { Avatar, AvatarFallback } from '../ui/avatar'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Card } from '../ui/card'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu'
import { ModalClose, ModalCloseSpacer } from '../ui/modal-close'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '../ui/sheet'
import { Switch } from '../ui/switch'

const SCROLL = { flex: 1 } as const
const APPEARANCE: Record<SchemeSetting, string> = { system: 'System', light: 'Light', dark: 'Dark' }
const EYE_D = [
  'M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Zm10-2.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z',
  'M3 3l18 18M10.6 10.6a2.5 2.5 0 0 0 3.5 3.5M9.9 5.2A10.7 10.7 0 0 1 12 5c6.5 0 10 7 10 7a17.5 17.5 0 0 1-3.2 4.1M6.6 6.6C3.9 8.4 2 12 2 12s3.5 7 10 7a10.4 10.4 0 0 0 5.4-1.6',
] as const

const readVersion = () => {
  try {
    return One.AppInfo.version
      ? `v${One.AppInfo.version}${One.AppInfo.build ? ` (${One.AppInfo.build})` : ''}`
      : (One.AppInfo.name ?? 'App')
  } catch {
    return 'App'
  }
}
const mask = (raw: string) => {
  const s = raw.trim(),
    at = s.indexOf('@')
  return at > 0 ? `${s[0]}••••${s.slice(at)}` : s.length <= 2 ? '••••' : `${s.slice(0, 2)}••••`
}

function SheetFrame(p: {
  open: boolean
  onOpenChange: (o: boolean) => void
  title: string
  snap: number
  children: ReactNode
}) {
  const { value } = useAppScheme()
  const { height } = useWindowSize()
  const iosStyle =
    platform === 'ios' && height > 0 ? { minHeight: Math.round(height * 0.92) } : undefined
  return (
    <Sheet open={p.open} onOpenChange={p.onOpenChange} snapPoints={[p.snap]}>
      <SheetContent
        showCloseButton={false}
        style={iosStyle}
        className={`h-[88dvh] bg-background px-4 pt-3 ${value === 'dark' ? 'mobile-dark scheme-dark' : 'mobile-light scheme-light'}`}
      >
        <div className="flex items-center justify-between gap-2 px-1">
          <ModalClose onClose={() => p.onOpenChange(false)} label="Close" />
          <SheetHeader className="flex-1 items-center pr-0 text-center">
            <SheetTitle>{p.title}</SheetTitle>
          </SheetHeader>
          <ModalCloseSpacer />
        </div>
        <Scroll style={SCROLL}>
          <div className="flex flex-col gap-4 pb-6">{p.children}</div>
        </Scroll>
      </SheetContent>
    </Sheet>
  )
}

function ProfileCard(p: {
  api: EmailAuthApi
  signedIn?: boolean
  haptics: boolean
  onOpen: () => void
}) {
  const acct = useQuery(p.api.account, p.signedIn ? {} : 'skip')
  const [reveal, setReveal] = useState(false)
  const label = p.signedIn ? (acct?.label ?? 'Account') : 'Sign in or create account'
  const masked = Boolean(p.signedIn && acct?.label && !reveal)
  return (
    <Card className="flex flex-row items-center gap-0 overflow-hidden p-0">
      <Button
        variant="ghost"
        aria-label={masked ? 'Account' : label}
        className="flex min-h-[72px] min-w-0 flex-1 items-center justify-between gap-3 rounded-none px-4 py-3 text-left sm:min-h-[72px]"
        onClick={p.onOpen}
      >
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <Avatar>
            <AvatarFallback className="bg-primary font-semibold text-primary-foreground">
              {p.signedIn && !reveal ? '•' : (acct?.label?.slice(0, 2).toUpperCase() ?? '?')}
            </AvatarFallback>
          </Avatar>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="truncate text-sm font-semibold text-foreground">
              {masked && acct?.label ? mask(acct.label) : label}
            </span>
            <span className="text-xs text-muted-foreground">
              {p.signedIn ? 'Manage your account' : 'Sync your data across devices'}
            </span>
          </div>
        </div>
        <span aria-hidden="true" className="text-base text-muted-foreground">
          ›
        </span>
      </Button>
      {p.signedIn && acct?.label ? (
        <Button
          variant="ghost"
          size="icon"
          className="me-1.5 h-11 w-11 shrink-0 text-muted-foreground hover:text-foreground sm:h-11 sm:w-11"
          aria-label={reveal ? 'Hide email' : 'Reveal email'}
          aria-pressed={reveal}
          onClick={() => {
            if (p.haptics) One.Haptics.selection()
            setReveal((v) => !v)
          }}
        >
          <svg
            width={18}
            height={18}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.7}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d={EYE_D[reveal ? 1 : 0]} />
          </svg>
        </Button>
      ) : null}
    </Card>
  )
}

function SheetList({ children }: { children: ReactNode }) {
  const items = Children.toArray(children).filter(Boolean)
  return (
    <div className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-card">
      {items.map((child, idx) => (
        <Fragment key={idx}>
          {idx > 0 ? <div role="none" className="h-px w-full shrink-0 bg-border" /> : null}
          {child}
        </Fragment>
      ))}
    </div>
  )
}

function SheetRow(p: {
  title: ReactNode
  subtitle?: ReactNode
  trailing?: ReactNode
  chevron?: boolean
  haptics?: boolean
  onClick?: () => void
}) {
  const inner = (
    <>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm leading-snug font-medium break-words text-foreground">
          {p.title}
        </span>
        {p.subtitle ? (
          <span className="text-xs leading-snug break-words text-muted-foreground">
            {p.subtitle}
          </span>
        ) : null}
      </div>
      {p.trailing || p.chevron ? (
        <span className="inline-flex shrink-0 items-center gap-2 text-muted-foreground">
          {p.trailing}
          {p.chevron ? (
            <span className="text-base leading-none text-muted-foreground" aria-hidden="true">
              ›
            </span>
          ) : null}
        </span>
      ) : null}
    </>
  )
  const cls =
    'flex min-h-12 w-full min-w-0 items-center justify-between gap-3 rounded-none border-0 bg-transparent px-4 py-3 text-left text-foreground'
  return p.onClick ? (
    <OneButton
      className={`${cls} cursor-pointer transition-colors hover:bg-accent/50`}
      onClick={() => {
        if (p.haptics) hapticSelection()
        p.onClick!()
      }}
    >
      {inner}
    </OneButton>
  ) : (
    <div className={cls}>{inner}</div>
  )
}

function BillingRow({ haptics, onOpen }: { haptics: boolean; onOpen: () => void }) {
  const s = usePaymentStatus()
  const plan = plans.find((x) => x.id === s?.plan)
  return (
    <SheetRow
      title="Plans & credits"
      trailing={
        <span className="text-sm tabular-nums">
          {s
            ? `${plan ? `${plan.name} · ` : ''}${Math.floor(s.credits).toLocaleString()} cr`
            : 'Manage'}
        </span>
      }
      chevron
      haptics={haptics}
      onClick={onOpen}
    />
  )
}

export type MobileSettingsSheetProps = {
  open: boolean
  onOpenChange: (o: boolean) => void
  api?: EmailAuthApi
  feedback?: FeedbackApi
  site?: string
  signedIn?: boolean
  haptics: boolean
  onHapticsChange: (e: boolean) => void
  onOpenLogin?: () => void
  onOpenPlans?: () => void
}

export function MobileSettingsSheet(p: MobileSettingsSheetProps) {
  const scheme = useAppScheme()
  const legal = useExternalLegal(p.site)
  const [extra, setExtra] = useState(getMobileSettingsItem)
  const [reporting, setReporting] = useState(false)
  const [copied, setCopied] = useState(false)
  const version = readVersion()

  useEffect(() => {
    const sync = () => setExtra(getMobileSettingsItem())
    sync()
    return subscribeMobileSettingsItem(sync)
  }, [])
  const close = (next: boolean) => {
    if (!next) {
      setReporting(false)
      setCopied(false)
    }
    p.onOpenChange(next)
  }
  const after = (fn: () => void) => {
    close(false)
    setTimeout(fn, 120)
  }

  return (
    <SheetFrame
      open={p.open}
      onOpenChange={close}
      title={reporting ? 'Report a bug or feedback' : 'Settings'}
      snap={0.93}
    >
      {reporting && p.feedback ? (
        <Card className="p-4">
          <FeedbackForm api={p.feedback} onClose={() => setReporting(false)} />
        </Card>
      ) : (
        <>
          {legal.error ? (
            <p
              role="alert"
              className="m-0 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              {legal.error}
            </p>
          ) : null}
          {p.api && p.onOpenLogin ? (
            <ProfileCard
              api={p.api}
              signedIn={p.signedIn}
              haptics={p.haptics}
              onOpen={() => after(p.onOpenLogin!)}
            />
          ) : null}
          {p.signedIn && ((paymentsEnabled && p.onOpenPlans) || extra) ? (
            <SheetList>
              {paymentsEnabled && p.onOpenPlans ? (
                <BillingRow haptics={p.haptics} onOpen={() => after(p.onOpenPlans!)} />
              ) : null}
              {extra ? (
                <SheetRow
                  title={extra.label}
                  trailing={
                    extra.summary ? <span className="text-sm">{extra.summary}</span> : undefined
                  }
                  chevron
                  haptics={p.haptics}
                  onClick={() => after(extra.onOpen)}
                />
              ) : null}
            </SheetList>
          ) : null}
          <SheetList>
            <DropdownMenu>
              <DropdownMenuTrigger
                className="flex min-h-12 w-full cursor-pointer items-center justify-between border-0 bg-transparent px-4 text-left text-sm font-medium text-foreground hover:bg-accent"
                aria-label={`Appearance, ${APPEARANCE[scheme.setting]}`}
              >
                <span>Appearance</span>
                <span className="text-sm text-muted-foreground">
                  {APPEARANCE[scheme.setting]} ⌵
                </span>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuRadioGroup
                  value={scheme.setting}
                  onValueChange={(v) => {
                    if (v === 'system' || v === 'light' || v === 'dark') scheme.set(v)
                  }}
                >
                  {(['system', 'light', 'dark'] as const).map((v) => (
                    <DropdownMenuRadioItem key={v} value={v}>
                      {APPEARANCE[v]}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <SheetRow
              title="Haptic feedback"
              trailing={
                <Switch
                  aria-label="Haptic feedback"
                  checked={p.haptics}
                  onCheckedChange={(n) => {
                    p.onHapticsChange(n)
                    if (n) One.Haptics.selection()
                  }}
                />
              }
            />
            {p.feedback ? (
              <SheetRow
                title="Report bug or feedback"
                chevron
                haptics={p.haptics}
                onClick={() => setReporting(true)}
              />
            ) : null}
          </SheetList>
          <SheetList>
            {legal.canOpen ? (
              <SheetRow
                title="Privacy Policy"
                trailing="↗"
                haptics={p.haptics}
                onClick={legal.openPrivacy}
              />
            ) : null}
            {legal.canOpen ? (
              <SheetRow
                title="Terms of Use"
                trailing="↗"
                haptics={p.haptics}
                onClick={legal.openTerms}
              />
            ) : null}
            <SheetRow
              title="Version"
              trailing={<span className="font-mono text-xs">{copied ? 'Copied' : version}</span>}
              haptics={p.haptics}
              onClick={() =>
                void One.Clipboard.setString(version)
                  .then((ok) => ok && setCopied(true))
                  .catch(() => {})
              }
            />
          </SheetList>
          {p.api && p.signedIn && p.open ? (
            <AccountActions api={p.api} onSignedOut={() => close(false)} />
          ) : null}
        </>
      )}
    </SheetFrame>
  )
}

export function MobilePlansSheet(p: {
  open: boolean
  onOpenChange: (o: boolean) => void
  signedIn?: boolean
  site?: string
  onOpenLogin?: () => void
}) {
  return (
    <SheetFrame open={p.open} onOpenChange={p.onOpenChange} title="Plans & credits" snap={0.92}>
      {p.signedIn && paymentsEnabled ? (
        <PaymentsPanel defaultExpanded site={p.site} />
      ) : (
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {plans.map((pl, i) => {
              const top = i === plans.length - 1 && plans.length > 1
              return (
                <div
                  key={pl.id}
                  className={`flex flex-col gap-2 rounded-xl border bg-card p-4 ${top ? 'border-brand/40' : 'border-border'}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <DisposablMark size={16} />
                      <strong className="text-sm font-semibold text-card-foreground">
                        {pl.name}
                      </strong>
                      {top ? (
                        <Badge variant="outline" className="border-brand/40 text-brand">
                          Popular
                        </Badge>
                      ) : null}
                    </div>
                    <span className="text-sm font-semibold text-card-foreground tabular-nums">
                      ${pl.dollars}/mo
                    </span>
                  </div>
                  <span className="text-xs text-muted-foreground">{pl.tagline}</span>
                </div>
              )
            })}
          </div>
          <SheetList>
            {topups.map((t) => (
              <SheetRow
                key={t.id}
                title={
                  <span className="inline-flex items-center gap-2">
                    <strong className="font-semibold tabular-nums">
                      {t.credits.toLocaleString()} {t.name}
                    </strong>
                    <Badge variant="secondary">Once</Badge>
                  </span>
                }
                subtitle={t.tagline}
                trailing={
                  <strong className="text-sm font-semibold text-foreground tabular-nums">
                    ${t.dollars}
                  </strong>
                }
              />
            ))}
          </SheetList>
          {p.onOpenLogin ? (
            <Button
              size="lg"
              className={`${BRAND_BTN} w-full`}
              onClick={() => {
                p.onOpenChange(false)
                setTimeout(p.onOpenLogin!, 120)
              }}
            >
              Sign in to subscribe or top up
            </Button>
          ) : (
            <p className="m-0 pt-1 text-center text-xs text-muted-foreground">
              Sign in with your {project.name} account to subscribe or top up credits.
            </p>
          )}
        </div>
      )}
    </SheetFrame>
  )
}
