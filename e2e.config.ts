import { htmlReporter } from '@e2e-dev/html-reporter'
import { web } from '@e2e-dev/web'
import { defineConfig } from 'e2e'

const appUrl = process.env.APP_URL?.trim()

const targetApp = appUrl
  ? { url: appUrl }
  : {
      url: 'http://127.0.0.1:0',
      command: {
        executable: 'bun',
        args: ['scripts/serve-e2e.ts', '--port', '{port}'],
        log: '.e2e/logs/app.log',
      },
    }

export default defineConfig({
  tests: 'e2e/**/*.e2e.ts',
  output: '.e2e',
  trace: 'on',
  video: 'on',
  reporters: ['list', htmlReporter()],
  targets: [
    {
      name: 'web',
      engine: web({ viewport: { width: 1440, height: 900 } }),
      app: targetApp,
    },
    {
      name: 'mobile-web',
      engine: web({ viewport: { width: 390, height: 844 } }),
      app: targetApp,
    },
  ],
})
