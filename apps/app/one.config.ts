import type { OneProjectOptions } from 'one'
import { resolveApp } from '@disposabl/kit/one'
import { paymentsEnabled } from '@disposabl/legacy-ui/features'
import project from '../../disposabl.json'

type KitPluginBuilder = {
  onResolve(
    filter: { filter: RegExp },
    callback: (args: {
      importer: string
      path: string
      resolveDir: string
    }) => { path: string } | undefined,
  ): unknown
}

const kitImports = {
  name: 'disposabl-imports',
  setup(build: KitPluginBuilder) {
    // Keep Play Billing and its Gradle build out of apps without payments.
    if (!paymentsEnabled) {
      const storeOffPath = decodeURIComponent(
        new URL('../../packages/legacy-ui/client/payments/Store.off.ts', import.meta.url).pathname,
      )
      build.onResolve({ filter: /^\.\.\/payments\/Store$/ }, () => ({
        path: storeOffPath,
      }))
    }
  },
}

const { options } = resolveApp(project, {
  bunPlugins: [kitImports],
  ...(paymentsEnabled && {
    androidModules: {
      sources: ['native/PlayBilling.kt'],
      dependencies: ['com.android.billingclient:billing:9.1.0'],
    },
  }),
})

export default {
  ...options,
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
