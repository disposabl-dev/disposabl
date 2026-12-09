// App detail modal (preview review / iOS install / Android install /
// preview QR), ported from Exact's AppDetailModalBody
// (apps/apps/app-detail.contract:710-882) as a one/ui adaptive Dialog.
//
// Stub state: previews carry no media and (usually) no platform URLs, so
// media areas render empty-state text and QR codes encode whatever URL is
// present (falling back to the slug path). WIRING: when backend data
// lands, pass real URLs/media — install buttons then open them; today
// they pulse only (marked inline).

import * as UI from 'one/ui'
import { One } from 'one'
import { qrMatrix, qrSvgPath } from '../../lib/qr'
import { pulse } from '../../lib/prefsStorage'
import { formatAge, type PlatformLink, type PreviewItem } from '../../lib/appDetail'
import { RADII, TOKENS, ld } from '../../lib/tokens'

export type AppDetailModalMode = 'preview-review' | 'ios' | 'android' | 'preview-qr'

const cardStyle = {
  width: '100%',
  boxSizing: 'border-box',
  paddingTop: 14,
  paddingBottom: 14,
  paddingLeft: 14,
  paddingRight: 14,
  borderRadius: 14,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: ld('#f5f3ee', '#141816'),
} satisfies One.CSSProperties

const cardTitleStyle = {
  fontSize: 14,
  fontWeight: 650,
  color: TOKENS.ink,
  margin: 0,
} satisfies One.CSSProperties

const mutedTextStyle = {
  color: TOKENS.muted,
  fontSize: 12.5,
  lineHeight: '19px',
  margin: 0,
} satisfies One.CSSProperties

const primaryButtonStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
  minHeight: 40,
  paddingLeft: 16,
  paddingRight: 16,
  borderRadius: 10,
  border: 'none',
  backgroundColor: TOKENS.publishBg,
  color: TOKENS.publishText,
  fontSize: 14,
  fontWeight: 650,
  cursor: 'pointer',
} satisfies One.CSSProperties

const secondaryButtonStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
  minHeight: 40,
  paddingLeft: 16,
  paddingRight: 16,
  borderRadius: 10,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surface,
  color: TOKENS.ink,
  fontSize: 13.5,
  fontWeight: 600,
  textDecoration: 'none',
  cursor: 'pointer',
} satisfies One.CSSProperties

const dangerButtonStyle = {
  ...secondaryButtonStyle,
  backgroundColor: TOKENS.dangerBg,
  color: TOKENS.dangerText,
  border: `1px solid ${ld('#dc262640', '#f8717145')}`,
}

const closeButtonStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minHeight: 38,
  paddingLeft: 16,
  paddingRight: 16,
  borderRadius: RADII.pill,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surfaceSubtle,
  color: TOKENS.ink,
  fontSize: 13.5,
  fontWeight: 600,
  cursor: 'pointer',
} satisfies One.CSSProperties

function QrImage({ text, size, label }: { text: string; size: number; label: string }) {
  let dim = size + 4
  let path = ''
  try {
    dim = qrMatrix(text).length + 4
    path = qrSvgPath(text)
  } catch {
    return <div aria-hidden="true" style={{ width: size, height: size, flexShrink: 0 }} />
  }
  return (
    <svg
      viewBox={`0 0 ${dim} ${dim}`}
      width={size}
      height={size}
      role="img"
      aria-label={label}
      style={{ display: 'block', flexShrink: 0 }}
    >
      <rect width={dim} height={dim} rx={1.6} fill="#ffffff" />
      <path d={path} fill="#101a32" />
    </svg>
  )
}

async function copyText(text: string): Promise<void> {
  try {
    await One.Clipboard.setString(text)
  } catch {
    // Clipboard unavailable — nothing to do.
  }
}

function statusLabel(preview: PreviewItem): string {
  switch (preview.status) {
    case 'published':
      return 'Published'
    case 'closed':
      return 'Closed'
    case 'archived':
      return 'Archived'
    case 'building':
      return 'Building'
    default:
      return 'In review'
  }
}

export function AppDetailModal({
  open,
  onOpenChange,
  mode,
  preview,
  slug,
  platformLink,
  onPublish,
  onDiscard,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  mode: AppDetailModalMode
  preview?: PreviewItem
  slug: string
  platformLink?: PlatformLink
  onPublish?: (id: string) => void
  onDiscard?: (id: string) => void
}) {
  const now = Date.now()
  const linkUrl = platformLink?.url ?? `/apps/${slug}`
  const title =
    mode === 'preview-review'
      ? 'Review preview'
      : mode === 'ios'
        ? 'Install on iPhone'
        : mode === 'android'
          ? 'Install on Android'
          : 'QR code'

  const close = () => onOpenChange(false)

  const publish = () => {
    if (preview) onPublish?.(preview.id)
    close()
  }
  const discard = () => {
    if (preview) onDiscard?.(preview.id)
    close()
  }

  return (
    <UI.Dialog.Root open={open} onOpenChange={onOpenChange} presentation="adaptive">
      <UI.Dialog.Viewport>
        <UI.Dialog.Backdrop />
        <UI.Dialog.Popup
          style={{
            boxSizing: 'border-box',
            width: '100%',
            maxWidth: '34rem',
            maxHeight: '85vh',
            overflowY: 'auto',
            paddingTop: 20,
            paddingBottom: 20,
            paddingLeft: 20,
            paddingRight: 20,
            borderRadius: RADII.dialog,
            border: `1px solid ${TOKENS.line}`,
            backgroundColor: TOKENS.surface,
            color: TOKENS.ink,
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <UI.Dialog.Title style={{ fontSize: 18, fontWeight: 700, margin: 0 }}>
                  {mode === 'preview-qr' && preview ? preview.title : title}
                </UI.Dialog.Title>
                <UI.Dialog.Description style={{ fontSize: 12.5, color: TOKENS.muted, marginTop: 2 }}>
                  {mode === 'preview-review' && preview
                    ? `${statusLabel(preview)} · ${formatAge(preview.createdAt, now)}`
                    : mode === 'ios'
                      ? 'Three ways to install this build on iPhone.'
                      : mode === 'android'
                        ? 'Install this build directly on Android.'
                        : 'Scan to open this build.'}
                </UI.Dialog.Description>
              </div>
              <UI.Dialog.Close aria-label="Close" style={closeButtonStyle}>
                Close
              </UI.Dialog.Close>
            </div>

            {mode === 'preview-review' && preview ? (
              <>
                <div style={cardStyle}>
                  <p style={mutedTextStyle}>No verification media yet.</p>
                </div>
                {preview.summary ? (
                  <p style={{ fontSize: 14, lineHeight: '22px', margin: 0 }}>{preview.summary}</p>
                ) : (
                  <p style={{ ...mutedTextStyle, fontSize: 13 }}>No summary yet.</p>
                )}
                {preview.delivery ? (
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      alignSelf: 'flex-start',
                      paddingTop: 4,
                      paddingBottom: 4,
                      paddingLeft: 9,
                      paddingRight: 9,
                      borderRadius: RADII.pill,
                      border: `1px solid ${TOKENS.line}`,
                      backgroundColor: TOKENS.surfaceSubtle,
                      color: preview.delivery === 'ota' ? TOKENS.publishText : ld('#1d4ed8', '#60a5fa'),
                      fontSize: 11,
                      fontWeight: 650,
                    }}
                  >
                    {preview.delivery === 'ota' ? 'OTA update' : 'Native build'}
                  </span>
                ) : null}
                <div style={{ display: 'flex', flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {preview.status === 'open' || preview.status === 'in-review' ? (
                    <button
                      type="button"
                      onClick={publish}
                      style={{ ...primaryButtonStyle, flex: 1 }}
                    >
                      {`Publish ${preview.title}`}
                    </button>
                  ) : null}
                  {preview.webUrl ? (
                    <a href={preview.webUrl} style={secondaryButtonStyle}>
                      Open web preview
                    </a>
                  ) : null}
                  {preview.status === 'open' || preview.status === 'in-review' ? (
                    <button type="button" onClick={discard} style={dangerButtonStyle}>
                      Discard
                    </button>
                  ) : null}
                </div>
              </>
            ) : null}

            {mode === 'ios' ? (
              <>
                <div style={cardStyle}>
                  <h3 style={cardTitleStyle}>Apple Developer</h3>
                  <p style={{ ...mutedTextStyle, marginTop: 6 }}>Not connected</p>
                  <button
                    type="button"
                    onClick={() => pulse('selection')}
                    style={{ ...secondaryButtonStyle, marginTop: 10 }}
                  >
                    Connect Apple Developer
                  </button>
                </div>
                <div style={cardStyle}>
                  <h3 style={cardTitleStyle}>Have a laptop?</h3>
                  <p style={{ ...mutedTextStyle, marginTop: 6 }}>
                    Download the IPA and install it from your computer (reinstall every 7 days).
                  </p>
                  {/* WIRING: open the IPA/artifact URL when backend provides one. */}
                  <button
                    type="button"
                    onClick={() => pulse('selection')}
                    style={{ ...secondaryButtonStyle, marginTop: 10 }}
                  >
                    Download IPA
                  </button>
                </div>
                <div style={cardStyle}>
                  <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    <QrImage text={linkUrl} size={76} label="QR code" />
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minWidth: 0 }}>
                      <h3 style={cardTitleStyle}>No laptop? Use AppDrop</h3>
                      <p style={mutedTextStyle}>Slowest route — scan or open on your phone.</p>
                      <div style={{ display: 'flex', flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                        {platformLink?.url ? (
                          <a href={platformLink.url} style={secondaryButtonStyle}>
                            Open AppDrop
                          </a>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => void copyText(linkUrl)}
                          style={secondaryButtonStyle}
                        >
                          Copy link
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </>
            ) : null}

            {mode === 'android' ? (
              <>
                <div style={cardStyle}>
                  <h3 style={cardTitleStyle}>Google Play Console</h3>
                  <p style={{ ...mutedTextStyle, marginTop: 6 }}>Not connected</p>
                  <button
                    type="button"
                    onClick={() => pulse('selection')}
                    style={{ ...secondaryButtonStyle, marginTop: 10 }}
                  >
                    Connect Google Play
                  </button>
                </div>
                <div style={cardStyle}>
                  <h3 style={cardTitleStyle}>Direct install</h3>
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: 10,
                      marginTop: 10,
                    }}
                  >
                    <QrImage text={linkUrl} size={136} label="QR code" />
                    <div style={{ display: 'flex', flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                      {/* WIRING: open the APK URL when backend provides one. */}
                      <button
                        type="button"
                        onClick={() => pulse('selection')}
                        style={{ ...primaryButtonStyle, flex: 1 }}
                      >
                        Install on this device
                      </button>
                      <button
                        type="button"
                        onClick={() => void copyText(linkUrl)}
                        style={secondaryButtonStyle}
                      >
                        Copy link
                      </button>
                    </div>
                  </div>
                </div>
              </>
            ) : null}

            {mode === 'preview-qr' ? (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
                <QrImage text={linkUrl} size={168} label="QR code" />
                <span
                  style={{
                    fontSize: 12,
                    color: TOKENS.muted,
                    maxWidth: '100%',
                    overflowWrap: 'anywhere',
                    textAlign: 'center',
                  }}
                >
                  {linkUrl}
                </span>
                <div style={{ display: 'flex', flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {platformLink?.url ? (
                    <a href={platformLink.url} style={{ ...primaryButtonStyle, textDecoration: 'none' }}>
                      Open
                    </a>
                  ) : preview?.webUrl ? (
                    <a href={preview.webUrl} style={{ ...primaryButtonStyle, textDecoration: 'none' }}>
                      Open
                    </a>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => void copyText(linkUrl)}
                    style={secondaryButtonStyle}
                  >
                    Copy link
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </UI.Dialog.Popup>
      </UI.Dialog.Viewport>
    </UI.Dialog.Root>
  )
}
