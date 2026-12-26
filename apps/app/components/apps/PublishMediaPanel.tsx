import { AlertDialog } from 'one/ui'
import { useEffect, useState } from 'react'
import { pickDocuments } from '../../lib/native'
import {
  APPLE_DISPLAY_OPTIONS,
  APPLE_PREVIEW_OPTIONS,
  displayTypeLabel,
  PLAY_IMAGE_OPTIONS,
  type AppleListingSnapshot,
  type PlayListingSnapshot,
  type StoreKind,
  type StoreListingSnapshot,
  type StoreMediaAssetItem,
} from '../../lib/publishingData'
import { Badge } from '../ui/badge'
import { Banner } from '../ui/banner'
import { Button } from '../ui/button'
import { EmptyState } from '../ui/empty-state'
import { Field, FieldDescription, FieldLabel } from '../ui/field'
import { Input } from '../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import { Skeleton } from '../ui/skeleton'
import { SwitchRow } from '../ui/switch-row'

const BADGE_TONE_CLASS = {
  neutral: 'border-transparent bg-secondary text-muted-foreground',
  success: 'border-transparent bg-[light-dark(#e7f5ed,#10261b)] text-[light-dark(#146c43,#34d399)]',
  warning: 'border-transparent bg-[light-dark(#fef5e1,#2e1f07)] text-[light-dark(#9a4d04,#fbbf24)]',
  danger: 'border-transparent bg-[light-dark(#fef1f2,#2b1215)] text-[light-dark(#b91c2e,#ff6b7a)]',
} as const

function OptionSelect({
  value,
  options,
  onChange,
  disabled,
  'aria-label': ariaLabel,
}: {
  value: string
  options: ReadonlyArray<{ value: string; label: string }>
  onChange: (next: string) => void
  disabled?: boolean
  'aria-label'?: string
}) {
  return (
    <Select
      presentation="adaptive"
      items={options.map((opt) => ({ value: opt.value, label: opt.label }))}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (typeof next === 'string' && next !== value) onChange(next)
      }}
    >
      <SelectTrigger aria-label={ariaLabel}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((opt) => (
          <SelectItem key={opt.value} value={opt.value} label={opt.label}>
            {opt.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export type PickedStoreFile = {
  uri: string
  fileName: string
  contentType: string
}

type PendingDelete =
  | { store: 'apple'; kind: 'screenshot' | 'preview'; assetId: string; label: string }
  | { store: 'play'; imageType: string; assetId?: string; label: string }

function stateTone(state?: string): 'success' | 'warning' | 'danger' | 'neutral' {
  const upper = (state || '').toUpperCase()
  if (upper === 'COMPLETE' || upper === 'UPLOADED') return 'success'
  if (upper.includes('FAIL') || upper.includes('ERROR')) return 'danger'
  if (upper.includes('UPLOAD') || upper.includes('PROCESS')) return 'warning'
  return 'neutral'
}

function isApple(store: StoreKind, l: StoreListingSnapshot | null): l is AppleListingSnapshot {
  return store === 'apple' && Boolean(l && 'screenshotSets' in l)
}

function isPlay(store: StoreKind, l: StoreListingSnapshot | null): l is PlayListingSnapshot {
  return store === 'play' && Boolean(l && 'images' in l)
}

export function PublishMediaPanel({
  store,
  locale,
  listing,
  loading,
  uploading,
  onRefresh,
  onUploadScreenshots,
  onUploadVideo,
  onSavePlayVideoUrl,
  onDeleteMedia,
}: {
  store: StoreKind
  locale: string
  listing: StoreListingSnapshot | null
  loading: boolean
  uploading: boolean
  onRefresh: () => void
  onUploadScreenshots: (input: {
    displayType: string
    replace: boolean
    files: PickedStoreFile[]
  }) => Promise<void>
  onUploadVideo: (input: {
    previewType: string
    replace: boolean
    posterTimeCode?: string
    file: PickedStoreFile
  }) => Promise<void>
  onSavePlayVideoUrl: (videoUrl: string) => Promise<void>
  onDeleteMedia: (target: PendingDelete) => Promise<void>
}) {
  const [displayType, setDisplayType] = useState<string>(
    store === 'apple' ? 'APP_IPHONE_67' : 'phoneScreenshots',
  )
  const [previewType, setPreviewType] = useState<string>('IPHONE_67')
  const [posterTimeCode, setPosterTimeCode] = useState('00:00:02:00')
  const [replaceExisting, setReplaceExisting] = useState(false)
  const [playVideoUrl, setPlayVideoUrl] = useState(
    isPlay(store, listing) ? (listing.listing?.video ?? '') : '',
  )
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null)
  const [deleting, setDeleting] = useState(false)

  useEffect(() => {
    if (isPlay(store, listing)) {
      setPlayVideoUrl(listing.listing?.video ?? '')
    } else {
      setPlayVideoUrl('')
    }
  }, [listing, locale, store])

  const displayOptions = store === 'apple' ? [...APPLE_DISPLAY_OPTIONS] : [...PLAY_IMAGE_OPTIONS]
  const currentDisplay = displayOptions.some((o) => o.value === displayType)
    ? displayType
    : displayOptions[0].value

  const handlePickScreenshots = async () => {
    const res = await pickDocuments({
      type: ['image/png', 'image/jpeg'],
      multiple: currentDisplay !== 'featureGraphic' && currentDisplay !== 'icon',
    })
    if (res.canceled || !res.assets?.length) return
    const files: PickedStoreFile[] = res.assets.slice(0, 10).map((a, idx) => ({
      uri: a.uri,
      fileName: a.name || `screenshot-${idx + 1}.png`,
      contentType: a.mimeType || 'image/png',
    }))
    await onUploadScreenshots({ displayType: currentDisplay, replace: replaceExisting, files })
  }

  const handlePickVideo = async () => {
    const res = await pickDocuments({
      type: ['video/mp4', 'video/quicktime'],
      multiple: false,
    })
    const asset = res.assets?.[0]
    if (res.canceled || !asset) return
    await onUploadVideo({
      previewType,
      replace: replaceExisting,
      posterTimeCode: posterTimeCode.trim() || undefined,
      file: {
        uri: asset.uri,
        fileName: asset.name || 'app-preview.mp4',
        contentType: asset.mimeType || 'video/mp4',
      },
    })
  }

  const confirmDelete = async () => {
    if (!pendingDelete || deleting) return
    setDeleting(true)
    try {
      await onDeleteMedia(pendingDelete)
      setPendingDelete(null)
    } finally {
      setDeleting(false)
    }
  }

  const renderAssetTile = (item: StoreMediaAssetItem, onRemove: () => void, subtitle?: string) => (
    <div key={item.id} className="ds-publish-media-tile">
      <div className="ds-publish-media-thumb">
        {item.url ? (
          <img
            src={item.url}
            alt={item.fileName || 'Store asset'}
            className="ds-publish-media-img"
          />
        ) : (
          <span className="ds-tabular" style={{ fontSize: 11, color: 'var(--ds-ink-muted)' }}>
            {item.width && item.height ? `${item.width}×${item.height}` : 'Asset'}
          </span>
        )}
      </div>
      <div className="ds-col" style={{ gap: 2, minWidth: 0 }}>
        <span className="ds-truncate" style={{ fontSize: 12, fontWeight: 500 }}>
          {item.fileName || item.id}
        </span>
        <div className="ds-row-between" style={{ gap: 6 }}>
          {item.state ? (
            <Badge variant="secondary" className={BADGE_TONE_CLASS[stateTone(item.state)]}>
              {item.state}
            </Badge>
          ) : (
            <span />
          )}
          {subtitle ? (
            <span className="ds-tabular" style={{ fontSize: 11, color: 'var(--ds-ink-muted)' }}>
              {subtitle}
            </span>
          ) : null}
        </div>
      </div>
      <Button
        variant="ghost"
        size="sm"
        disabled={uploading || deleting}
        onClick={onRemove}
      >
        Remove
      </Button>
    </div>
  )

  return (
    <div className="ds-col" style={{ gap: 12 }}>
      {/* Upload screenshots card */}
      <div className="ds-publish-card">
        <div className="ds-row-between" style={{ gap: 8 }}>
          <span className="ds-publish-section-title">Upload screenshots</span>
          <Button
            variant="secondary"
            size="sm"
            disabled={loading || uploading}
            onClick={onRefresh}
          >
            Refresh
          </Button>
        </div>
        <Field>
          <FieldLabel>{store === 'apple' ? 'Device display' : 'Graphic slot'}</FieldLabel>
          <OptionSelect
            aria-label={
              store === 'apple' ? 'Apple screenshot display type' : 'Google Play graphic slot'
            }
            value={currentDisplay}
            options={displayOptions}
            onChange={setDisplayType}
            disabled={uploading}
          />
        </Field>
        <SwitchRow
          title="Replace existing set"
          subtitle="Clear current assets in this slot before uploading."
          checked={replaceExisting}
          onCheckedChange={setReplaceExisting}
        />
        <div className="ds-row" style={{ justifyContent: 'flex-end' }}>
          <Button
            variant="default"
            size="sm"
            disabled={uploading}
            onClick={() => void handlePickScreenshots()}
          >
            {uploading ? 'Uploading…' : 'Choose screenshots'}
          </Button>
        </div>
      </div>

      {/* Video card */}
      <div className="ds-publish-card">
        <span className="ds-publish-section-title">
          {store === 'apple' ? 'App Preview video' : 'Promo video'}
        </span>
        {store === 'apple' ? (
          <>
            <div className="ds-publish-two-col">
              <Field>
                <FieldLabel>Preview size</FieldLabel>
                <OptionSelect
                  aria-label="Apple App Preview size"
                  value={previewType}
                  options={[...APPLE_PREVIEW_OPTIONS]}
                  onChange={setPreviewType}
                  disabled={uploading}
                />
              </Field>
              <Field>
                <FieldLabel>Poster frame</FieldLabel>
                <Input
                  aria-label="Poster frame timecode"
                  value={posterTimeCode}
                  onValueChange={setPosterTimeCode}
                  placeholder="00:00:02:00"
                  className="ds-publish-input ds-mono"
                />
              </Field>
            </div>
            <div className="ds-row-between" style={{ gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12, color: 'var(--ds-ink-muted)' }}>
                MP4/MOV · 15–30s · 30 fps · H.264
              </span>
              <Button
                variant="secondary"
                size="sm"
                disabled={uploading}
                onClick={() => void handlePickVideo()}
              >
                {uploading ? 'Uploading…' : 'Upload video'}
              </Button>
            </div>
          </>
        ) : (
          <>
            <Field>
              <FieldLabel>YouTube URL</FieldLabel>
              <Input
                aria-label="Google Play promo YouTube URL"
                value={playVideoUrl}
                onValueChange={setPlayVideoUrl}
                placeholder="https://youtu.be/..."
                className="ds-publish-input"
              />
              <FieldDescription>
                Google Play API links promo videos from YouTube rather than raw MP4 uploads.
              </FieldDescription>
            </Field>
            <div className="ds-row" style={{ justifyContent: 'flex-end' }}>
              <Button
                variant="secondary"
                size="sm"
                disabled={uploading}
                onClick={() => void onSavePlayVideoUrl(playVideoUrl.trim())}
              >
                Save video URL
              </Button>
            </div>
          </>
        )}
      </div>

      {/* Live uploaded library */}
      {loading && !listing ? (
        <div className="ds-publish-card">
          <Skeleton className="h-[84px] w-full" />
          <Skeleton className="h-[84px] w-full" />
        </div>
      ) : isApple(store, listing) ? (
        <>
          {listing.screenshotSets.length === 0 && listing.previewSets.length === 0 ? (
            <EmptyState
              title="No store media yet"
              description={`Upload iPhone 6.9", iPhone Duo, or App Preview assets for ${locale}.`}
            />
          ) : null}

          {listing.screenshotSets.map((set) => (
            <div key={set.id} className="ds-publish-card">
              <div className="ds-row-between">
                <span className="ds-publish-section-title">
                  {displayTypeLabel('apple', set.displayType)}
                </span>
                <Badge variant="secondary" className={BADGE_TONE_CLASS.neutral}>
                  <span className="ds-tabular">{set.count}</span>
                </Badge>
              </div>
              {set.items?.length ? (
                <div className="ds-publish-media-grid">
                  {set.items.map((item) =>
                    renderAssetTile(
                      item,
                      () =>
                        setPendingDelete({
                          store: 'apple',
                          kind: 'screenshot',
                          assetId: item.id,
                          label: item.fileName || item.id,
                        }),
                      item.width && item.height ? `${item.width}×${item.height}` : undefined,
                    ),
                  )}
                </div>
              ) : (
                <span style={{ fontSize: 12, color: 'var(--ds-ink-muted)' }}>
                  No screenshots uploaded in this set.
                </span>
              )}
            </div>
          ))}

          {listing.previewSets.map((set) => (
            <div key={set.id} className="ds-publish-card">
              <div className="ds-row-between">
                <span className="ds-publish-section-title">
                  Preview · {displayTypeLabel('apple', set.previewType)}
                </span>
                <Badge variant="secondary" className={BADGE_TONE_CLASS.neutral}>
                  <span className="ds-tabular">{set.count}</span>
                </Badge>
              </div>
              {set.items?.length ? (
                <div className="ds-publish-media-grid">
                  {set.items.map((item) =>
                    renderAssetTile(
                      item,
                      () =>
                        setPendingDelete({
                          store: 'apple',
                          kind: 'preview',
                          assetId: item.id,
                          label: item.fileName || item.id,
                        }),
                      item.posterFrameTimeCode,
                    ),
                  )}
                </div>
              ) : null}
            </div>
          ))}
        </>
      ) : isPlay(store, listing) ? (
        PLAY_IMAGE_OPTIONS.map((slot) => {
          const items = listing.imageSets?.[slot.value] ?? []
          const count = listing.images[slot.value] ?? items.length
          if (count === 0 && items.length === 0) return null
          return (
            <div key={slot.value} className="ds-publish-card">
              <div className="ds-row-between" style={{ gap: 8 }}>
                <span className="ds-publish-section-title">{slot.label}</span>
                <div className="ds-row" style={{ gap: 8 }}>
                  <Badge variant="secondary" className={BADGE_TONE_CLASS.neutral}>
                    <span className="ds-tabular">{count}</span>
                  </Badge>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={uploading || deleting}
                    onClick={() =>
                      setPendingDelete({
                        store: 'play',
                        imageType: slot.value,
                        label: slot.label,
                      })
                    }
                  >
                    Clear
                  </Button>
                </div>
              </div>
              {items.length ? (
                <div className="ds-publish-media-grid">
                  {items.map((item) =>
                    renderAssetTile(item, () =>
                      setPendingDelete({
                        store: 'play',
                        imageType: slot.value,
                        assetId: item.id,
                        label: item.fileName || `${slot.label} image`,
                      }),
                    ),
                  )}
                </div>
              ) : null}
            </div>
          )
        })
      ) : (
        <Banner
          tone="info"
          title="Connect store first"
          description="Link your store listing to inspect and update screenshots or videos."
        />
      )}

      <AlertDialog.Root
        open={Boolean(pendingDelete)}
        onOpenChange={(next) => {
          if (!next && !deleting) setPendingDelete(null)
        }}
      >
        <AlertDialog.Viewport className="ds-dialog-viewport">
          <AlertDialog.Backdrop forceRender className="ds-dialog-backdrop" />
          <AlertDialog.Popup className="ds-dialog-popup" aria-label="Remove store media">
            <AlertDialog.Title className="ds-modal-title" style={{ fontSize: 17 }}>
              Remove {pendingDelete?.label ?? 'asset'}?
            </AlertDialog.Title>
            <AlertDialog.Description className="ds-modal-lead">
              This removes the asset directly from{' '}
              {store === 'apple' ? 'App Store Connect' : 'Google Play'}. You can re-upload anytime.
            </AlertDialog.Description>
            <div className="ds-row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <AlertDialog.Close cancel className="ds-btn ds-secondary-pill" disabled={deleting}>
                Cancel
              </AlertDialog.Close>
              <Button
                variant="destructive"
                size="sm"
                disabled={deleting}
                onClick={() => void confirmDelete()}
              >
                {deleting ? 'Removing…' : 'Remove'}
              </Button>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Viewport>
      </AlertDialog.Root>
    </div>
  )
}
