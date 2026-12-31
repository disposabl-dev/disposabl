import { cn } from '@disposabl/kit/client/ui/utils'
import { platform } from 'one'
import { DisposablLoader } from '../design/Brand'
import { ActionBtn } from '../shared/SettingRow'

export type SandboxCanvasFrameProps = {
  url: string | null
  appId?: string | null
  boardReady: boolean
  boardStarting: boolean
  reloadKey: number
  onRetry?: () => void
}

export function SandboxCanvasStandby({
  boardStarting,
  onRetry,
}: {
  boardStarting: boolean
  onRetry?: () => void
}) {
  const heading = boardStarting ? 'Starting Disposabl Canvas' : 'Waiting for Disposabl Canvas'
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-ds-canvas p-6 text-center">
      <DisposablLoader label={heading} />
      <div className="flex flex-col items-center gap-1">
        <p className="m-0 text-sm font-semibold text-ds-ink">{heading}</p>
        <p className="m-0 max-w-[300px] text-[13px] leading-relaxed text-ds-ink-muted">
          {boardStarting
            ? 'Preparing your workspace screens in the running sandbox.'
            : 'Canvas will appear automatically once your app workspace is ready.'}
        </p>
      </div>
      {onRetry ? (
        <ActionBtn
          variant="outline"
          icon="refresh"
          className={cn(
            'mt-1 border-ds-border-strong px-4',
            platform === 'android'
              ? 'min-h-12 sm:min-h-12'
              : platform === 'ios'
                ? 'min-h-11 sm:min-h-11'
                : 'min-h-11 sm:min-h-9',
          )}
          onClick={onRetry}
        >
          Check again
        </ActionBtn>
      ) : null}
    </div>
  )
}
