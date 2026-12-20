import { apiEnabled, authenticationEnabled } from './features'

// Shared by One's static export and Convex's HTTP router.
export const signupPaths = ['/sign-up', '/signup', '/get-started']
export const accountPaths = authenticationEnabled
  ? [...signupPaths, '/sign-in', '/signin', '/login', '/device', '/connect', '/download']
  : []
export const changelogPaths = ['/changelog', '/changelog-full']
export const legalPaths = ['/legal/privacy', '/legal/terms-of-use']
export const openApiPaths = apiEnabled ? ['/openapi'] : []
export const webPaths = [...accountPaths, ...changelogPaths, ...legalPaths, ...openApiPaths]
