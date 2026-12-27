import { cn } from '@disposabl/kit/client/ui/utils'
import { DisposablLoader } from '../design/Brand'
import { DemoAppCanvas } from './DemoAppCanvas'
import type { LivePreviewProps } from './previewAnnotation'

export type { LivePreviewProps } from './previewAnnotation'

export const LivePreview = ({
  app,
  url,
  building,
  compact = false,
  flush = false,
}: LivePreviewProps) => (
  <div
    className={cn(
      'relative box-border flex w-full items-center justify-center overflow-hidden bg-ds-canvas',
      compact ? 'min-h-[236px]' : 'min-h-[264px]',
      flush ? 'border-b border-ds-border p-0' : 'rounded-2xl border border-ds-border p-3',
    )}
  >
    {building && !url ? (
      <DisposablLoader label="Building preview" />
    ) : (
      <div
        className={cn(
          'flex w-full flex-col overflow-hidden bg-ds-screen',
          compact ? 'min-h-[210px]' : 'min-h-[244px]',
          !flush && 'rounded-[14px] border border-ds-border-strong shadow-ds-md',
        )}
      >
        <DemoAppCanvas app={app} url={url} compact />
      </div>
    )}
  </div>
)
