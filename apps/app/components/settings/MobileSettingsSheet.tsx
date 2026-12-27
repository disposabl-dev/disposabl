import type { EmailAuthApi } from '@disposabl/kit/client/auth'
import {
  useAppScheme,
  useExternalLegal,
  type SchemeSetting,
} from '@disposabl/kit/client/auth/hooks'
import type { FeedbackApi } from '@disposabl/kit/client/feedback'
import { FeedbackForm } from '@disposabl/kit/client/feedback/ui'
import { usePaymentStatus } from '@disposabl/kit/client/payments'
import {
  Avatar,
  AvatarFallback,
  Badge,
  Button,
  Card,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  Switch,
} from '@disposabl/kit/client/ui'
import { useQuery } from 'convex/react'
import { One, platform, useWindowSize } from 'one'
import { Button as OneButton, Scroll } from 'one/ui'
import { useEffect, useState, type ReactNode } from 'react'
import { plans, topups } from '../../../../payments'
import { paymentsEnabled, project } from '../../lib/features'
import {
  getMobileSettingsItem,
  subscribeMobileSettingsItem,
} from '../../lib/mobileSettingsRegistry'
import { hapticSelection } from '../../lib/native'
import { AccountActions } from '../auth/AccountActions'
import { DisposablMark } from '../design/Brand'
import { Glyph } from '../design/Icons'
import { PaymentsPanel } from '../payments/PaymentsPanel'
import { AlertBox, BRAND_BTN, MetaStack, SettingGroup } from '../shared/SettingRow'
import { ModalClose, ModalCloseSpacer } from '../ui/modal-close'

const APPEARANCE: Record<SchemeSetting, string> = { system: 'System', light: 'Light', dark: 'Dark' }
const ROW_CLS =
  'flex min-h-12 w-full min-w-0 items-center justify-between gap-3 rounded-none border-0 bg-transparent px-4 py-3 text-left text-foreground'
const TRIG_CLS =
  'flex min-h-12 w-full cursor-pointer items-center justify-between border-0 bg-transparent px-4 text-left text-sm font-medium text-foreground hover:bg-accent'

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
  const s = raw.trim()
  const at = s.indexOf('@')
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
  return (
    <Sheet open={p.open} onOpenChange={p.onOpenChange} snapPoints={[p.snap]}>
      <SheetContent
        showCloseButton={false}
        style={
          platform === 'ios' && height > 0 ? { minHeight: Math.round(height * 0.92) } : undefined
        }
        className={`h-[88dvh] bg-background px-4 pt-3 ${value === 'dark' ? 'mobile-dark scheme-dark' : 'mobile-light scheme-light'}`}
      >
        <div className="flex items-center justify-between gap-2 px-1">
          <ModalClose onClose={() => p.onOpenChange(false)} label="Close" />
          <SheetHeader className="flex-1 items-center pr-0 text-center">
            <SheetTitle>{p.title}</SheetTitle>
          </SheetHeader>
          <ModalCloseSpacer />
        </div>
        <Scroll style={{ flex: 1 }}>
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
          <MetaStack
            title={masked && acct?.label ? mask(acct.label) : label}
            sub={p.signedIn ? 'Manage your account' : 'Sync your data across devices'}
            titleCls="truncate font-semibold"
          />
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
          <Glyph name={reveal ? 'eye-off' : 'eye'} size={18} />
        </Button>
      ) : null}
    </Card>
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
      <MetaStack title={p.title} sub={p.subtitle} titleCls="break-words" />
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
  return p.onClick ? (
    <OneButton
      className={`${ROW_CLS} cursor-pointer transition-colors hover:bg-accent/50`}
      onClick={() => {
        if (p.haptics) hapticSelection()
        p.onClick!()
      }}
    >
      {inner}
    </OneButton>
  ) : (
    <div className={ROW_CLS}>{inner}</div>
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
          {legal.error ? <AlertBox>{legal.error}</AlertBox> : null}
          {p.api && p.onOpenLogin ? (
            <ProfileCard
              api={p.api}
              signedIn={p.signedIn}
              haptics={p.haptics}
              onOpen={() => after(p.onOpenLogin!)}
            />
          ) : null}
          {p.signedIn && ((paymentsEnabled && p.onOpenPlans) || extra) ? (
            <SettingGroup>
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
            </SettingGroup>
          ) : null}
          <SettingGroup>
            <DropdownMenu>
              <DropdownMenuTrigger
                className={TRIG_CLS}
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
          </SettingGroup>
          <SettingGroup>
            {legal.canOpen
              ? (
                  [
                    ['Privacy Policy', legal.openPrivacy],
                    ['Terms of Use', legal.openTerms],
                  ] as const
                ).map(([t, fn]) => (
                  <SheetRow key={t} title={t} trailing="↗" haptics={p.haptics} onClick={fn} />
                ))
              : null}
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
          </SettingGroup>
          {p.api && p.signedIn && p.open ? (
            <AccountActions api={p.api} onSignedOut={() => close(false)} />
          ) : null}
        </>
      )}
    </SheetFrame>
  )
}

export const MobilePlansSheet = (p: {
  open: boolean
  onOpenChange: (o: boolean) => void
  signedIn?: boolean
  site?: string
  onOpenLogin?: () => void
}) => (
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
        <SettingGroup>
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
        </SettingGroup>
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
