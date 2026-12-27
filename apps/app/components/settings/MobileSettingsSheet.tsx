import type { EmailAuthApi } from '@disposabl/kit/client/auth'
import {
  useAppScheme,
  useExternalLegal,
  type SchemeSetting,
} from '@disposabl/kit/client/auth/hooks'
import type { FeedbackApi } from '@disposabl/kit/client/feedback'
import { usePaymentStatus } from '@disposabl/kit/client/payments'
import { useQuery } from 'convex/react'
import { api as convexApi } from '../../../../packages/backend/convex/_generated/api'
import { formatCredits } from '../../lib/types'
import { One, platform, useWindowSize } from 'one'
import { Scroll } from 'one/ui'
import { useEffect, useState } from 'react'
import { plans, topups } from '../../../../payments'
import { paymentsEnabled, project } from '../../lib/features'
import {
  getMobileSettingsItem,
  subscribeMobileSettingsItem,
  type MobileSettingsExtraItem,
} from '../../lib/mobileSettingsRegistry'
import { AccountActions } from '../auth/AccountActions'
import { DisposablMark } from '../design/Brand'
import { FeedbackForm } from '../FeedbackDialog'
import { PaymentsPanel } from '../payments/PaymentsPanel'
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
import { Separator } from '../ui/separator'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '../ui/sheet'
import { Switch } from '../ui/switch'

const APPEARANCE_LABELS: Record<SchemeSetting, string> = {
  system: 'System',
  light: 'Light',
  dark: 'Dark',
}

function readAppInfo(): { version?: string | null; build?: string | null; name?: string | null } {
  try {
    return {
      version: One.AppInfo.version,
      build: One.AppInfo.build,
      name: One.AppInfo.name,
    }
  } catch {
    return { name: 'App' }
  }
}

function maskIdentity(raw: string): string {
  const trimmed = raw.trim()
  const at = trimmed.indexOf('@')
  if (at > 0) return `${trimmed[0]}••••${trimmed.slice(at)}`
  return trimmed.length <= 2 ? '••••' : `${trimmed.slice(0, 2)}••••`
}

function useMobileSettingsExtraItem(): MobileSettingsExtraItem | null {
  const [item, setItem] = useState<MobileSettingsExtraItem | null>(() => getMobileSettingsItem())
  useEffect(() => {
    const sync = () => setItem(getMobileSettingsItem())
    sync()
    return subscribeMobileSettingsItem(sync)
  }, [])
  return item
}

function EyeIcon({ visible }: { visible: boolean }) {
  return (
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
      {visible ? (
        <path d="M3 3l18 18M10.6 10.6a2.5 2.5 0 0 0 3.5 3.5M9.9 5.2A10.7 10.7 0 0 1 12 5c6.5 0 10 7 10 7a17.5 17.5 0 0 1-3.2 4.1M6.6 6.6C3.9 8.4 2 12 2 12s3.5 7 10 7a10.4 10.4 0 0 0 5.4-1.6" />
      ) : (
        <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Zm10-2.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z" />
      )}
    </svg>
  )
}

function ProfileCard({
  api,
  signedIn,
  haptics,
  onOpen,
}: {
  api: EmailAuthApi
  signedIn?: boolean
  haptics: boolean
  onOpen: () => void
}) {
  const account = useQuery(api.account, signedIn ? {} : 'skip')
  const [revealIdentity, setRevealIdentity] = useState(false)
  const label = signedIn ? (account?.label ?? 'Account') : 'Sign in or create account'
  const masked = Boolean(signedIn && account?.label && !revealIdentity)
  const visibleLabel = masked && account?.label ? maskIdentity(account.label) : label
  const initials = account?.label ? account.label.slice(0, 2).toUpperCase() : '?'

  return (
    <Card className="flex flex-row items-center overflow-hidden p-0">
      <Button
        variant="ghost"
        aria-label={masked ? 'Account' : label}
        className="flex min-h-[72px] min-w-0 flex-1 items-center justify-between gap-3 rounded-none px-4 py-3 text-left sm:min-h-[72px]"
        onClick={onOpen}
      >
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <Avatar>
            <AvatarFallback className="bg-primary font-semibold text-primary-foreground">
              {signedIn && !revealIdentity ? '•' : initials}
            </AvatarFallback>
          </Avatar>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="truncate text-sm font-semibold text-foreground">{visibleLabel}</span>
            <span className="text-xs text-muted-foreground">
              {signedIn ? 'Manage your account' : 'Sync your data across devices'}
            </span>
          </div>
        </div>
        <span aria-hidden="true" className="text-base text-muted-foreground">
          ›
        </span>
      </Button>
      {signedIn && account?.label ? (
        <Button
          variant="ghost"
          size="icon"
          className="mr-1.5 h-11 w-11 shrink-0 text-muted-foreground hover:text-foreground sm:h-11 sm:w-11"
          aria-label={revealIdentity ? 'Hide email' : 'Reveal email'}
          aria-pressed={revealIdentity}
          onClick={() => {
            if (haptics) One.Haptics.selection()
            setRevealIdentity((v) => !v)
          }}
        >
          <EyeIcon visible={revealIdentity} />
        </Button>
      ) : null}
    </Card>
  )
}

function BillingRow({ onOpen }: { onOpen: () => void }) {
  const status = usePaymentStatus()
  const reactive = useQuery(convexApi.billing.liveBalance, {})
  const credits =
    reactive !== undefined && reactive !== null
      ? reactive.credits
      : status
        ? status.credits
        : null
  const planId =
    reactive !== undefined && reactive !== null && reactive.plan !== undefined
      ? reactive.plan
      : (status?.plan ?? null)
  const activePlan = plans.find((p) => p.id === planId) ?? null
  const summary =
    credits !== null
      ? `${activePlan ? `${activePlan.name} · ` : ''}${formatCredits(credits)} cr`
      : 'Manage'

  return (
    <Button
      variant="ghost"
      className="flex min-h-12 w-full items-center justify-between rounded-none px-4 text-left sm:min-h-12"
      onClick={onOpen}
    >
      <span className="text-sm font-medium text-foreground">Plans & credits</span>
      <span className="flex items-center gap-1.5 text-sm text-muted-foreground tabular-nums">
        <span>{summary}</span>
        <span aria-hidden="true">›</span>
      </span>
    </Button>
  )
}

export type MobileSettingsSheetProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  api?: EmailAuthApi
  feedback?: FeedbackApi
  site?: string
  signedIn?: boolean
  haptics: boolean
  onHapticsChange: (enabled: boolean) => void
  onOpenLogin?: () => void
  onOpenPlans?: () => void
}

export function MobileSettingsSheet({
  open,
  onOpenChange,
  api,
  feedback,
  site,
  signedIn,
  haptics,
  onHapticsChange,
  onOpenLogin,
  onOpenPlans,
}: MobileSettingsSheetProps) {
  const scheme = useAppScheme()
  const legal = useExternalLegal(site)
  const { height: winHeight } = useWindowSize()
  const extraSettingsItem = useMobileSettingsExtraItem()
  const [reporting, setReporting] = useState(false)
  const [copiedVersion, setCopiedVersion] = useState(false)

  const { version, build, name: appName } = readAppInfo()
  const versionText = version ? `v${version}${build ? ` (${build})` : ''}` : (appName ?? 'App')

  function handleOpenChange(next: boolean) {
    if (!next) {
      setReporting(false)
      setCopiedVersion(false)
    }
    onOpenChange(next)
  }

  function afterClose(action: () => void) {
    handleOpenChange(false)
    setTimeout(action, 120)
  }

  const iosSheetStyle =
    platform === 'ios' && winHeight > 0 ? { minHeight: Math.round(winHeight * 0.92) } : undefined

  return (
    <Sheet open={open} onOpenChange={handleOpenChange} snapPoints={[0.93]}>
      <SheetContent
        showCloseButton={false}
        style={iosSheetStyle}
        className={`h-[88dvh] bg-background px-4 pt-3 ${
          scheme.value === 'dark' ? 'mobile-dark scheme-dark' : 'mobile-light scheme-light'
        }`}
      >
        <div className="flex items-center justify-between gap-2 px-1">
          <ModalClose onClose={() => handleOpenChange(false)} label="Close" />
          <SheetHeader className="flex-1 items-center pr-0 text-center">
            <SheetTitle>{reporting ? 'Report a bug or feedback' : 'Settings'}</SheetTitle>
          </SheetHeader>
          <ModalCloseSpacer />
        </div>

        <Scroll style={{ flex: 1 }}>
          <div className="flex flex-col gap-4 pb-6">
            {reporting && feedback ? (
              <Card className="p-4">
                <FeedbackForm api={feedback} onClose={() => setReporting(false)} />
              </Card>
            ) : (
              <>
                {legal.error && (
                  <p
                    role="alert"
                    className="m-0 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                  >
                    {legal.error}
                  </p>
                )}

                {api && onOpenLogin && (
                  <ProfileCard
                    api={api}
                    signedIn={signedIn}
                    haptics={haptics}
                    onOpen={() => afterClose(onOpenLogin)}
                  />
                )}

                {signedIn && (paymentsEnabled || extraSettingsItem) && (
                  <Card className="gap-0 overflow-hidden p-0">
                    {paymentsEnabled && onOpenPlans && (
                      <BillingRow onOpen={() => afterClose(onOpenPlans)} />
                    )}
                    {paymentsEnabled && onOpenPlans && extraSettingsItem && <Separator />}
                    {extraSettingsItem && (
                      <Button
                        variant="ghost"
                        className="flex min-h-12 w-full items-center justify-between rounded-none px-4 text-left sm:min-h-12"
                        onClick={() => afterClose(extraSettingsItem.onOpen)}
                      >
                        <span className="text-sm font-medium text-foreground">
                          {extraSettingsItem.label}
                        </span>
                        <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
                          {extraSettingsItem.summary ? (
                            <span>{extraSettingsItem.summary}</span>
                          ) : null}
                          <span aria-hidden="true">›</span>
                        </span>
                      </Button>
                    )}
                  </Card>
                )}

                <Card className="gap-0 overflow-hidden p-0">
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      className="flex min-h-12 w-full cursor-pointer items-center justify-between border-0 bg-transparent px-4 text-left text-sm font-medium text-foreground hover:bg-accent"
                      aria-label={`Appearance, ${APPEARANCE_LABELS[scheme.setting]}`}
                    >
                      <span>Appearance</span>
                      <span className="text-sm text-muted-foreground">
                        {APPEARANCE_LABELS[scheme.setting]} ⌵
                      </span>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuRadioGroup
                        value={scheme.setting}
                        onValueChange={(value) => {
                          if (value === 'system' || value === 'light' || value === 'dark') {
                            scheme.set(value)
                          }
                        }}
                      >
                        <DropdownMenuRadioItem value="system">System</DropdownMenuRadioItem>
                        <DropdownMenuRadioItem value="light">Light</DropdownMenuRadioItem>
                        <DropdownMenuRadioItem value="dark">Dark</DropdownMenuRadioItem>
                      </DropdownMenuRadioGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>

                  <Separator />

                  <div className="flex min-h-12 items-center justify-between px-4">
                    <span className="text-sm font-medium text-foreground">Haptic feedback</span>
                    <Switch
                      aria-label="Haptic feedback"
                      checked={haptics}
                      onCheckedChange={(next) => {
                        onHapticsChange(next)
                        if (next) One.Haptics.selection()
                      }}
                    />
                  </div>

                  {feedback && (
                    <>
                      <Separator />
                      <Button
                        variant="ghost"
                        className="flex min-h-12 w-full items-center justify-between rounded-none px-4 text-left sm:min-h-12"
                        onClick={() => setReporting(true)}
                      >
                        <span className="text-sm font-medium text-foreground">
                          Report bug or feedback
                        </span>
                        <span aria-hidden="true" className="text-muted-foreground">
                          ›
                        </span>
                      </Button>
                    </>
                  )}
                </Card>

                <Card className="gap-0 overflow-hidden p-0">
                  {legal.canOpen && (
                    <>
                      <Button
                        variant="ghost"
                        className="flex min-h-12 w-full items-center justify-between rounded-none px-4 text-left sm:min-h-12"
                        onClick={legal.openPrivacy}
                      >
                        <span className="text-sm font-medium text-foreground">Privacy Policy</span>
                        <span aria-hidden="true" className="text-muted-foreground">
                          ↗
                        </span>
                      </Button>
                      <Separator />
                      <Button
                        variant="ghost"
                        className="flex min-h-12 w-full items-center justify-between rounded-none px-4 text-left sm:min-h-12"
                        onClick={legal.openTerms}
                      >
                        <span className="text-sm font-medium text-foreground">Terms of Use</span>
                        <span aria-hidden="true" className="text-muted-foreground">
                          ↗
                        </span>
                      </Button>
                      <Separator />
                    </>
                  )}
                  <Button
                    variant="ghost"
                    className="flex min-h-12 w-full items-center justify-between rounded-none px-4 text-left sm:min-h-12"
                    onClick={() => {
                      void One.Clipboard.setString(versionText)
                        .then((ok) => {
                          if (ok) setCopiedVersion(true)
                        })
                        .catch(() => {})
                    }}
                  >
                    <span className="text-sm font-medium text-foreground">Version</span>
                    <span className="font-mono text-xs text-muted-foreground">
                      {copiedVersion ? 'Copied' : versionText}
                    </span>
                  </Button>
                </Card>

                {api && signedIn && open && (
                  <AccountActions api={api} onSignedOut={() => handleOpenChange(false)} />
                )}
              </>
            )}
          </div>
        </Scroll>
      </SheetContent>
    </Sheet>
  )
}

export function MobilePlansSheet({
  open,
  onOpenChange,
  signedIn,
  site,
  onOpenLogin,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  signedIn?: boolean
  site?: string
  onOpenLogin?: () => void
}) {
  const scheme = useAppScheme()
  const { height: winHeight } = useWindowSize()
  const iosSheetStyle =
    platform === 'ios' && winHeight > 0 ? { minHeight: Math.round(winHeight * 0.92) } : undefined

  return (
    <Sheet open={open} onOpenChange={onOpenChange} snapPoints={[0.92]}>
      <SheetContent
        showCloseButton={false}
        style={iosSheetStyle}
        className={`h-[88dvh] bg-background px-4 pt-3 ${
          scheme.value === 'dark' ? 'mobile-dark scheme-dark' : 'mobile-light scheme-light'
        }`}
      >
        <div className="flex items-center justify-between gap-2 px-1">
          <ModalClose onClose={() => onOpenChange(false)} label="Close" />
          <SheetHeader className="flex-1 items-center pr-0 text-center">
            <SheetTitle>Plans & credits</SheetTitle>
          </SheetHeader>
          <ModalCloseSpacer />
        </div>

        <Scroll style={{ flex: 1 }}>
          <div className="pb-6">
            {signedIn && paymentsEnabled ? (
              <PaymentsPanel defaultExpanded site={site} />
            ) : (
              <div className="flex flex-col gap-3">
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {plans.map((plan, index) => {
                    const isTopTier = index === plans.length - 1 && plans.length > 1
                    return (
                      <div
                        key={plan.id}
                        className={`flex flex-col gap-2 rounded-xl border p-4 ${
                          isTopTier ? 'border-brand/40 bg-card' : 'border-border bg-card'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <DisposablMark size={16} />
                            <strong className="text-sm font-semibold text-card-foreground">
                              {plan.name}
                            </strong>
                            {isTopTier ? (
                              <Badge
                                variant="outline"
                                className="border-brand/40 text-[11px] text-brand"
                              >
                                Popular
                              </Badge>
                            ) : null}
                          </div>
                          <span className="text-sm font-semibold text-card-foreground tabular-nums">
                            ${plan.dollars}/mo
                          </span>
                        </div>
                        <span className="text-xs text-muted-foreground">{plan.tagline}</span>
                      </div>
                    )
                  })}
                </div>

                {topups.map((topup) => (
                  <div
                    key={topup.id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3"
                  >
                    <div className="flex flex-col gap-0.5">
                      <div className="flex items-center gap-2">
                        <strong className="text-sm font-semibold text-card-foreground">
                          {topup.credits.toLocaleString()} {topup.name}
                        </strong>
                        <Badge variant="secondary" className="text-[11px]">
                          Once
                        </Badge>
                      </div>
                      <span className="text-xs text-muted-foreground">{topup.tagline}</span>
                    </div>
                    <span className="text-sm font-semibold text-card-foreground tabular-nums">
                      ${topup.dollars}
                    </span>
                  </div>
                ))}

                {onOpenLogin ? (
                  <Button
                    size="lg"
                    className="w-full border-transparent bg-brand text-brand-foreground hover:opacity-90"
                    onClick={() => {
                      onOpenChange(false)
                      setTimeout(onOpenLogin, 120)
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
          </div>
        </Scroll>
      </SheetContent>
    </Sheet>
  )
}
