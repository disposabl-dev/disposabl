import { htmlReporter } from '@e2e-dev/html-reporter'
import { web } from '@e2e-dev/web'
import { defineConfig, server } from 'e2e'
import { githubEmulator } from './e2e/services/emulators.ts'

const appUrl = process.env.APP_URL?.trim()

const appServer = server({
  executable: 'bun',
  args: ({ port }) => ['scripts/serve-e2e.ts', '--port', String(port)],
  needs: { github: githubEmulator },
  env: ({ services }) => ({
    GITHUB_API_URL: services.github.url,
  }),
  log: '.e2e/logs/app.log',
  autoStart: false,
})

const targetApp = appUrl ? { url: appUrl } : ({ service: 'app' } as const)

export default defineConfig({
  tests: 'e2e/**/*.e2e.ts',
  output: '.e2e',
  trace: 'retain-on-failure',
  video: 'retain-on-failure',
  services: {
    github: githubEmulator,
    app: appServer,
  },
  reporters: ['list', htmlReporter()],
  targets: [
    {
      name: 'web',
      engine: web({
        app: targetApp,
        viewport: { width: 1440, height: 900 },
      }),
    },
    {
      name: 'mobile-web',
      engine: web({
        app: targetApp,
        viewport: { width: 390, height: 844 },
      }),
    },
  ],
})
