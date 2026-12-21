import { ModalClose } from '@disposabl/kit/client/ui'
import { Dialog, Input } from 'one/ui'
import { useEffect, useRef, useState } from 'react'
import { buildAppIconSvg, deriveDefaultPackageName, isValidPackageName } from '../../lib/appIcon'
import { renderSvgToIconBlob, type PickedLogo } from '../../lib/iconUpload'
import { hapticImpact, hapticSelection, revokePreviewUri } from '../../lib/native'
import type { AppItem } from '../../lib/types'
import { AppGlyphTile, DisposablInlineLoader } from '../design/Brand'
import { Glyph } from '../design/Icons'
import { useWorkspace } from '../shell/WorkspaceContext'
import { LogoPickerButton } from './LogoPickerButton'

export function AppBrandingModal({
  open,
  onOpenChange,
  app,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  app: AppItem
}) {
  const { isDemo, updateAppBranding, showToast } = useWorkspace()
  const fallbackPkg = app.packageName || deriveDefaultPackageName(app.name, app.githubOwner)
  const [packageName, setPackageName] = useState(fallbackPkg)
  const [logoVariant, setLogoVariant] = useState(0)
  const [generatedSelected, setGeneratedSelected] = useState(false)
  const [pickedLogo, setPickedLogo] = useState<PickedLogo | null>(null)
  const [clearIcon, setClearIcon] = useState(false)
  const [saving, setSaving] = useState(false)
  const pickedRef = useRef<PickedLogo | null>(null)
  pickedRef.current = pickedLogo

  useEffect(() => {
    if (!open) return
    setPackageName(app.packageName || deriveDefaultPackageName(app.name, app.githubOwner))
    setLogoVariant(0)
    setGeneratedSelected(false)
    setClearIcon(false)
    setPickedLogo((prev) => {
      if (prev) revokePreviewUri(prev.uri)
      return null
    })
  }, [open, app.packageName, app.name, app.githubOwner])

  useEffect(() => {
    return () => {
      if (pickedRef.current) revokePreviewUri(pickedRef.current.uri)
    }
  }, [])

  if (!open) return null

  const trimmedPkg = packageName.trim().toLowerCase()
  const pkgValid = isValidPackageName(trimmedPkg)
  const previewIconUrl = clearIcon
    ? null
    : pickedLogo
      ? pickedLogo.uri
      : generatedSelected
        ? null
        : app.iconUrl

  const handleSave = async () => {
    if (saving || !pkgValid) return
    setSaving(true)
    hapticImpact('light')
    try {
      if (pickedLogo) {
        await updateAppBranding({
          appId: app._id,
          packageName: trimmedPkg,
          iconFile: { uri: pickedLogo.uri, mediaType: pickedLogo.mediaType },
        })
      } else if (generatedSelected) {
        const svg = buildAppIconSvg(app.name, app.slug, logoVariant)
        if (isDemo) {
          await updateAppBranding({
            appId: app._id,
            packageName: trimmedPkg,
            iconSvg: svg,
          })
        } else {
          const rendered = await renderSvgToIconBlob(svg)
          const objectUrl =
            typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
              ? URL.createObjectURL(rendered.blob)
              : ''
          try {
            await updateAppBranding({
              appId: app._id,
              packageName: trimmedPkg,
              iconFile: {
                uri: objectUrl,
                mediaType: rendered.contentType,
                blob: rendered.blob,
              },
              iconSvg: svg,
            })
          } finally {
            if (objectUrl) revokePreviewUri(objectUrl)
          }
        }
      } else {
        await updateAppBranding({
          appId: app._id,
          packageName: trimmedPkg,
          ...(clearIcon ? { clearIcon: true } : {}),
        })
      }
      showToast('App identity updated', 'success')
      onOpenChange(false)
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not update app identity', 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog.Root
      open
      presentation="adaptive"
      onOpenChange={(next) => {
        if (!saving) onOpenChange(next)
      }}
    >
      <Dialog.Viewport>
        <Dialog.Backdrop className="ds-dialog-backdrop" />
        <Dialog.Popup aria-label={`Edit ${app.name} identity`} className="ds-dialog-popup">
          <div className="ds-row-between">
            <Dialog.Title className="ds-modal-title">App identity</Dialog.Title>
            <ModalClose onClose={() => onOpenChange(false)} label="Close" />
          </div>

          <div className="ds-row" style={{ gap: 14, alignItems: 'center' }}>
            <AppGlyphTile
              name={app.name}
              slug={app.slug}
              iconUrl={previewIconUrl}
              variantOffset={logoVariant}
              size={64}
            />
            <div className="ds-col" style={{ flex: 1, minWidth: 0, gap: 8 }}>
              <div className="ds-row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <LogoPickerButton
                  label="Upload logo"
                  ariaLabel="Upload app logo"
                  compact
                  disabled={saving}
                  onPick={(logo) => {
                    if (pickedLogo) revokePreviewUri(pickedLogo.uri)
                    setPickedLogo(logo)
                    setGeneratedSelected(false)
                    setClearIcon(false)
                  }}
                  onError={(msg) => showToast(msg, 'error')}
                />
                <button
                  type="button"
                  className="ds-btn ds-secondary-pill ds-pill-sm"
                  aria-label="Generate new logo"
                  disabled={saving}
                  onClick={() => {
                    hapticSelection()
                    if (pickedLogo) {
                      revokePreviewUri(pickedLogo.uri)
                      setPickedLogo(null)
                    }
                    setClearIcon(false)
                    setGeneratedSelected(true)
                    setLogoVariant((v) => v + 1)
                  }}
                >
                  <Glyph name="sparkle" size={13} />
                  <span>Generate</span>
                </button>
              </div>
              <span style={{ fontSize: 12, color: 'var(--ds-ink-muted)' }}>
                PNG, JPEG, WebP, or SVG. Shown in Disposabl and native builds.
              </span>
            </div>
          </div>

          <div className="ds-col" style={{ gap: 6 }}>
            <label
              htmlFor="ds-edit-package-name"
              style={{ fontSize: 13, fontWeight: 500, color: 'var(--ds-ink-secondary)' }}
            >
              Package name
            </label>
            <Input
              id="ds-edit-package-name"
              aria-label="Package name"
              placeholder="com.yourname.myapp"
              value={packageName}
              onValueChange={setPackageName}
              className="ds-identity-input ds-mono"
            />
            {!pkgValid ? (
              <span style={{ fontSize: 12, color: 'var(--ds-error)' }}>
                Use lowercase letters, numbers, and dots (e.g. com.acme.pocketchef).
              </span>
            ) : null}
          </div>

          <button
            type="button"
            className="ds-btn ds-coral-pill ds-sheet-cta"
            disabled={saving || !pkgValid}
            onClick={() => void handleSave()}
          >
            {saving ? <DisposablInlineLoader /> : <span>Save changes</span>}
          </button>
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Root>
  )
}
