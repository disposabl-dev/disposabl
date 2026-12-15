import { One } from 'one'
import * as UI from 'one/ui'
import { useState } from 'react'
import { AppDetailView } from '../apps/AppDetailView'
import { LivePreview } from '../apps/LivePreview'
import { Glyph } from '../design/Icons'
import { useWorkspace } from '../shell/WorkspaceContext'

export function WorkspaceRightPanel({
  onClose,
  compact = false,
}: {
  onClose?: () => void
  compact?: boolean
}) {
  const { apps, activeApp, selectApp, isDemo, setNewAppOpen } = useWorkspace()
  const [mobileFrame, setMobileFrame] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)

  if (!activeApp) {
    return (
      <div
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 32,
          gap: 12,
          textAlign: 'center',
        }}
      >
        <Glyph name="apps" size={28} color="var(--ds-ink-muted)" />
        <div style={{ fontSize: 15.5, fontWeight: 650 }}>No app selected</div>
        <button
          type="button"
          className="ds-btn ds-primary-pill"
          onClick={() => setNewAppOpen(true)}
        >
          <Glyph name="plus" size={15} />
          <span>Create App</span>
        </button>
      </div>
    )
  }

  const webDep = activeApp.deployments.find((d) => d.platform === 'web')

  return (
    <section
      aria-label={`${activeApp.name} inspector and live preview`}
      style={{
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: 'var(--ds-bg)',
      }}
    >
      {/* Sleek Split Header Bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '10px 14px',
          borderBottom: '1px solid var(--ds-border)',
          flexWrap: 'wrap',
        }}
      >
        <UI.Menu.Root>
          <UI.Menu.Trigger
            className="ds-btn ds-secondary-pill"
            aria-label="Switch inspected app"
            style={{ minHeight: 34, padding: '0 12px', fontSize: 13, gap: 7 }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: 999,
                backgroundColor:
                  webDep?.status === 'building' ? 'var(--ds-coral-mark)' : 'var(--ds-emerald)',
              }}
            />
            <span>{activeApp.name}</span>
            <Glyph name="chevron-down" size={13} color="var(--ds-ink-muted)" />
          </UI.Menu.Trigger>
          <UI.Menu.Popup
            sideOffset={6}
            align="start"
            style={{
              minWidth: 200,
              padding: 6,
              borderRadius: 16,
              backgroundColor: 'var(--ds-elevated)',
              border: '1px solid var(--ds-border-strong)',
              boxShadow: '0 14px 36px rgba(0,0,0,0.22)',
              zIndex: 70,
            }}
          >
            {apps.map((app) => (
              <UI.Menu.Item
                key={app._id}
                onClick={() => {
                  One.Haptics.selection()
                  selectApp(app.slug, false)
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '8px 10px',
                  borderRadius: 10,
                  fontSize: 13.5,
                  fontWeight: app.slug === activeApp.slug ? 700 : 500,
                  color: 'var(--ds-ink)',
                }}
              >
                <span>{app.name}</span>
                {app.slug === activeApp.slug ? <Glyph name="check" size={14} /> : null}
              </UI.Menu.Item>
            ))}
          </UI.Menu.Popup>
        </UI.Menu.Root>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            className="ds-btn ds-icon-circle-sm"
            aria-label={
              mobileFrame ? 'Switch to full width preview' : 'Switch to 390px mobile preview'
            }
            onClick={() => {
              One.Haptics.selection()
              setMobileFrame((v) => !v)
            }}
            style={
              mobileFrame
                ? { backgroundColor: 'var(--ds-inverse)', color: 'var(--ds-inverse-ink)' }
                : undefined
            }
          >
            <Glyph name={mobileFrame ? 'laptop' : 'phone'} size={15} />
          </button>

          <button
            type="button"
            className="ds-btn ds-icon-circle-sm"
            aria-label="Reload preview"
            onClick={() => {
              One.Haptics.selection()
              setReloadKey((k) => k + 1)
            }}
          >
            <Glyph name="refresh" size={14} />
          </button>

          {webDep?.url ? (
            <button
              type="button"
              className="ds-btn ds-icon-circle-sm"
              aria-label={`Open ${activeApp.name} live site`}
              onClick={() => void One.Linking.open(webDep.url!)}
            >
              <Glyph name="external" size={14} />
            </button>
          ) : null}

          {onClose ? (
            <button
              type="button"
              className="ds-btn ds-icon-circle-sm"
              aria-label="Close split view"
              onClick={onClose}
            >
              <Glyph name="close" size={15} />
            </button>
          ) : null}
        </div>
      </div>

      {/* Scrollable Stage + Embedded App Details */}
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
        <div style={{ padding: '14px 16px 0' }}>
          <LivePreview
            app={activeApp}
            url={webDep?.url}
            building={webDep?.status === 'building' || webDep?.status === 'pending'}
            mobileFrame={mobileFrame}
            reloadKey={reloadKey}
            isDemo={isDemo}
            compact={compact}
          />
        </div>
        <AppDetailView app={activeApp} embeddedInSplit />
      </div>
    </section>
  )
}
