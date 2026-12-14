import changelog from './changelog.generated'
import { authenticationEnabled } from './features'

// Shared by One's static export and Convex's HTTP router.
export const signupPaths = ['/sign-up', '/signup', '/get-started']
const accountPaths = [...signupPaths, '/sign-in', '/signin', '/login', '/device', '/connect', '/download']
export const changelogPaths = ['/changelog', ...changelog.days.map((day) => `/changelog/${day.date}`)]
export const webPaths = [
  ...(authenticationEnabled ? accountPaths : []),
  ...changelogPaths,
  '/legal/privacy',
  '/legal/terms-of-use',
]
