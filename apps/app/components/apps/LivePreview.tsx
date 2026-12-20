import type { AppItem } from '../../lib/types'
import { DisposablLoader } from '../design/Brand'
import { DemoAppCanvas } from './DemoAppCanvas'
import type { PreviewAppearance, PreviewViewportPreset } from './previewAnnotation'

export type LivePreviewProps = {
  app: AppItem
  url?: string
  building?: boolean
  mobileFrame?: boolean
  viewportPreset?: PreviewViewportPreset
  appearance?: PreviewAppearance
  annotateMode?: boolean
  onSendAnnotation?: (prompt: string) => void
  onDraftAnnotation?: (prompt: string) => void
  onExitAnnotate?: () => void
  canvasMode?: boolean
  chatActive?: boolean
  reloadKey?: number
  onReload?: () => void
  onExitCanvas?: () => void
  isDemo?: boolean
  compact?: boolean
  flush?: boolean
}

export function LivePreview({
  app,
  url,
  building,
  compact = false,
  flush = false,
}: LivePreviewProps) {
  return (
    <div
      className="ds-workbench-stage"
      style={{
        width: '100%',
        minHeight: compact ? 236 : flush ? 264 : 264,
        borderRadius: flush ? 0 : 16,
        border: flush ? 'none' : '1px solid var(--ds-border)',
        borderBottom: '1px solid var(--ds-border)',
        padding: flush ? 0 : '12px 12px 12px',
      }}
    >
      {building && !url ? (
        <DisposablLoader label="Building preview" />
      ) : (
        <div
          className={flush ? undefined : 'ds-web-frame'}
          style={{
            width: '100%',
            minHeight: compact ? 210 : 244,
            display: 'flex',
            flexDirection: 'column',
            backgroundColor: 'var(--ds-screen)',
            overflow: 'hidden',
          }}
        >
          <DemoAppCanvas app={app} url={url} compact />
        </div>
      )}
    </div>
  )
}
