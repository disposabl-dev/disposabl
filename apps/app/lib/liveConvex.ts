import { useConvexAvailable } from '@disposabl/kit/client/auth'
import { isEmbeddedFrame } from './urlSync'

export function useCanUseLiveConvex(embeddedCheck: () => boolean = isEmbeddedFrame): boolean {
  const convexAvailable = useConvexAvailable()
  return convexAvailable && Boolean(process.env.VITE_CONVEX_URL) && !embeddedCheck()
}
