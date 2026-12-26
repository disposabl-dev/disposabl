import { useQuery } from 'convex/react'
import { api } from '../../../../packages/backend/convex/_generated/api'
import type { Id } from '../../../../packages/backend/convex/_generated/dataModel'
import { getDemoAppSettingsPayload, type AppSettingsPayload } from '../../lib/settingsData'
import type { AppItem } from '../../lib/types'
import { canUseLiveConvex } from '../../lib/workspaceData'
import { Glyph } from '../design/Icons'

function SummaryContent({
  app,
  payload,
  onOpenSettings,
}: {
  app: AppItem
  payload: AppSettingsPayload | null | undefined
  onOpenSettings: () => void
}) {
  const customSecretsCount = payload?.secrets.filter((s) => s.category === 'custom').length ?? 0
  const appleOn = Boolean(payload?.auth.apple.enabled)
  const googleOn = Boolean(payload?.auth.google.enabled)

  const parts: string[] = []
  if (appleOn) parts.push('Apple')
  if (googleOn) parts.push('Google')
  if (customSecretsCount > 0) {
    parts.push(`${customSecretsCount} ${customSecretsCount === 1 ? 'secret' : 'secrets'}`)
  }

  const subline = parts.length > 0 ? parts.join(' · ') : 'Sign-in providers, secrets & env vars'
  const pillLabel =
    appleOn || googleOn
      ? 'Configured'
      : customSecretsCount > 0
        ? `${customSecretsCount}`
        : 'Configure'
  const pillTone = appleOn || googleOn ? 'live' : 'neutral'

  return (
    <button
      type="button"
      className="ds-btn ds-publish-summary"
      aria-label={`Manage settings and sign-in for ${app.name}`}
      onClick={onOpenSettings}
    >
      <div className="ds-col" style={{ gap: 2, minWidth: 0, flex: 1 }}>
        <div className="ds-row" style={{ gap: 7, minWidth: 0 }}>
          <Glyph
            name="settings"
            size={14}
            color={appleOn || googleOn ? 'var(--ds-emerald)' : 'var(--ds-ink-secondary)'}
          />
          <span className="ds-truncate" style={{ fontSize: 13.5, fontWeight: 620 }}>
            App Settings
          </span>
        </div>
        <span
          className="ds-truncate"
          style={{ fontSize: 11.5, color: 'var(--ds-ink-muted)', paddingLeft: 21 }}
        >
          {subline}
        </span>
      </div>

      <div className="ds-row" style={{ gap: 6, flexShrink: 0 }}>
        <span className={`ds-publish-pill is-${pillTone}`}>{pillLabel}</span>
        <Glyph name="chevron-right" size={14} color="var(--ds-ink-muted)" />
      </div>
    </button>
  )
}

function LiveAppSettingsSummaryRow({
  app,
  onOpenSettings,
}: {
  app: AppItem
  onOpenSettings: () => void
}) {
  const live = useQuery(api.apps.settings.get, { appId: app._id as Id<'apps'> }) as
    AppSettingsPayload | null | undefined
  return <SummaryContent app={app} payload={live} onOpenSettings={onOpenSettings} />
}

export function AppSettingsSummaryRow({
  app,
  isDemo,
  isAuthenticated,
  onOpenSettings,
}: {
  app: AppItem
  isDemo: boolean
  isAuthenticated: boolean
  onOpenSettings: () => void
}) {
  if (app.isV2 || (app.access ?? 'owner') !== 'owner') {
    return null
  }
  if (
    !isDemo &&
    isAuthenticated &&
    canUseLiveConvex() &&
    !app._id.startsWith('sample_') &&
    !app._id.startsWith('local_')
  ) {
    return <LiveAppSettingsSummaryRow app={app} onOpenSettings={onOpenSettings} />
  }
  return (
    <SummaryContent
      app={app}
      payload={getDemoAppSettingsPayload(app)}
      onOpenSettings={onOpenSettings}
    />
  )
}
