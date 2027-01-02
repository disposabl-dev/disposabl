import type { OneProjectOptions } from 'one'
import { configurePayments, resolveApp } from '@disposabl/kit/one'
import app from '../../disposabl.json'

const convexDeployment = process.env.CONVEX_DEPLOYMENT?.trim().split(/\s+/)[0] ?? ''
const disposablEnv = process.env.DISPOSABL_ENV?.trim().toLowerCase()
if (
  !process.env.GITHUB_ACTIONS &&
  /^(dev|local):[a-zA-Z0-9._-]+$/.test(convexDeployment) &&
  disposablEnv !== 'production' &&
  disposablEnv !== 'staging' &&
  !process.env.ONE_PUBLIC_DEV_CANVAS_PREVIEW
) {
  process.env.ONE_PUBLIC_DEV_CANVAS_PREVIEW = '1'
}

const posthogDisabled =
  process.env.ONE_PUBLIC_POSTHOG_DISABLED === '1' ||
  process.env.ONE_PUBLIC_DISPOSABL_CANVAS_DEV === '1' ||
  Boolean(process.env.CONVEX_PREVIEW_NAME) ||
  Boolean(disposablEnv && disposablEnv !== 'production') ||
  /^(dev|local):[a-zA-Z0-9._-]+$/.test(convexDeployment)
if (posthogDisabled) {
  process.env.ONE_PUBLIC_POSTHOG_DISABLED = '1'
}

const { options } = resolveApp(app, configurePayments(app, import.meta))

export default {
  ...options,
  nativeCompiler: {
    ...options.nativeCompiler,
    define: {
      ...options.nativeCompiler.define,
      ...(posthogDisabled
        ? { 'process.env.ONE_PUBLIC_POSTHOG_DISABLED': JSON.stringify('1') }
        : {}),
    },
  },
  build: {
    ...options.build,
    securityScan: {
      level: 'error',
      safePatterns: ['ONE_PUBLIC_', 'phc_'],
    },
  },
  native: options.native
    ? {
        ...options.native,
        app: {
          ...options.native.app,
          speech: {
            microphone: 'Use your microphone to dictate prompts and messages.',
            recognition: 'Turn your speech into editable text in Disposabl.',
          },
        },
      }
    : false,
} satisfies OneProjectOptions
