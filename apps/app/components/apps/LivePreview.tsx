import type { AppItem } from '../../lib/types'
import { DisposablLoader } from '../design/Brand'
import { DemoAppCanvas } from './DemoAppCanvas'

export function LivePreview({
  app,
  url,
  building,
  compact = false,
  flush = false,
}: {
  app: AppItem
  url?: string
  building?: boolean
  mobileFrame?: boolean
  canvasMode?: boolean
  chatActive?: boolean
  reloadKey?: number
  onReload?: () => void
  onExitCanvas?: () => void
  isDemo?: boolean
  compact?: boolean
  flush?: boolean
}) {
  return (
    <div
      className="ds-workbench-stage"
      style={{
        width: '100%',
        minHeight: compact ? 236 : flush ? 276 : 264,
        borderRadius: flush ? 0 : 16,
        border: flush ? 'none' : '1px solid var(--ds-border)',
        borderBottom: '1px solid var(--ds-border)',
        padding: flush ? '12px 14px 14px' : '12px 12px 12px',
      }}
    >
      {building && !url ? (
        <DisposablLoader label="Building preview" />
      ) : (
        <div
          className="ds-web-frame"
          style={{
            width: '100%',
            minHeight: compact ? 210 : 244,
          }}
        >
          <DemoAppCanvas app={app} url={url} compact />
        </div>
      )}
    </div>
  )
}
