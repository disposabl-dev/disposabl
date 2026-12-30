import { SandboxCanvasStandby, type SandboxCanvasFrameProps } from './SandboxCanvasStandby'

export type { SandboxCanvasFrameProps } from './SandboxCanvasStandby'

export function SandboxCanvasFrame({ boardStarting, onRetry }: SandboxCanvasFrameProps) {
  return <SandboxCanvasStandby boardStarting={boardStarting} onRetry={onRetry} />
}
