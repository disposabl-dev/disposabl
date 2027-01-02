import type { OneProjectOptions } from 'one'
import { configurePayments, resolveApp } from '@disposabl/kit/one'
import app from '../../disposabl.json'

const convexDeployment = process.env.CONVEX_DEPLOYMENT?.trim().split(/\s+/)[0] ?? ''
const disposablEnv = process.env.DISPOSABL_ENV?.trim().toLowerCase() ?? ''
const isOneDev =
  process.argv.slice(2).find((arg) => !arg.startsWith('-')) === 'dev' &&
  process.env.NODE_ENV !== 'production' &&
  !process.env.GITHUB_ACTIONS
const canvasDev = process.env.ONE_PUBLIC_DISPOSABL_CANVAS_DEV === '1'
const nativeCanvasBridge = canvasDev || isOneDev
const isSimulatorBuild = process.argv.some(
  (arg, i, arr) =>
    arg === 'ios-simulator' ||
    arg === '--target=ios-simulator' ||
    (arg === '--target' && arr[i + 1] === 'ios-simulator'),
)
const githubRef = process.env.GITHUB_REF?.trim() ?? ''
const isNonMainCi =
  process.env.GITHUB_ACTIONS === 'true' &&
  Boolean(githubRef) &&
  githubRef !== 'refs/heads/main' &&
  !githubRef.startsWith('refs/tags/')
const nonProductionEnv: string | null = process.env.CONVEX_PREVIEW_NAME?.trim()
  ? 'preview'
  : disposablEnv && disposablEnv !== 'production'
    ? disposablEnv
    : /^(dev|local):/i.test(convexDeployment) || isSimulatorBuild || nativeCanvasBridge
      ? 'development'
      : isNonMainCi && disposablEnv !== 'production'
        ? 'preview'
        : null
if (
  !process.env.GITHUB_ACTIONS &&
  /^(dev|local):[a-zA-Z0-9._-]+$/.test(convexDeployment) &&
  disposablEnv !== 'production' &&
  disposablEnv !== 'staging' &&
  !process.env.ONE_PUBLIC_DEV_CANVAS_PREVIEW
) {
  process.env.ONE_PUBLIC_DEV_CANVAS_PREVIEW = '1'
}

const { options } = resolveApp(app, configurePayments(app, import.meta))

export default {
  ...options,
  app: {
    ...options.app,
    ...(nonProductionEnv
      ? {
          meta: {
            ...((options.app as { meta?: Record<string, string> }).meta ?? {}),
            environment: nonProductionEnv,
          },
        }
      : {}),
  },
  ...(nonProductionEnv
    ? {
        nativeCompiler: {
          ...options.nativeCompiler,
          define: {
            ...options.nativeCompiler?.define,
            'process.env.DISPOSABL_ENV': JSON.stringify(nonProductionEnv),
          },
        },
      }
    : {}),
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
