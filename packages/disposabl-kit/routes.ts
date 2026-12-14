import { authenticationEnabled } from './features'

// Shared by One's static export and Convex's HTTP router.
export const signupPaths = ['/sign-up', '/signup', '/get-started']
const accountPaths = [...signupPaths, '/sign-in', '/signin', '/login', '/device', '/connect', '/download']
export const webPaths = [
  ...(authenticationEnabled ? accountPaths : []),
  '/legal/privacy',
  '/legal/terms-of-use',
]
