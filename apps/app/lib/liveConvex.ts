import { useConvexAvailable } from '@disposabl/kit/client/auth'
import { isEmbeddedFrame } from './urlSync'

export const canUseLiveConvex = (embeddedCheck: () => boolean = isEmbeddedFrame) =>
  Boolean(process.env.VITE_CONVEX_URL) && !embeddedCheck()

export function useCanUseLiveConvex(embeddedCheck: () => boolean = isEmbeddedFrame): boolean {
  const convexAvailable = useConvexAvailable()
  return canUseLiveConvex(embeddedCheck) && convexAvailable
}
