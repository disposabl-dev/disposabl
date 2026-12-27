import { createEmulator, type SeedConfig, type ServiceName } from 'emulate'
import { defineService } from 'e2e'

export type EmulatorServiceOptions = {
  hostname?: string
  port?: number
  seed?: SeedConfig
}

export function createEmulatorService(service: ServiceName, options: EmulatorServiceOptions = {}) {
  return defineService({
    async *start({ signal }) {
      if (signal.aborted) {
        throw signal.reason instanceof Error ? signal.reason : new Error('Service startup aborted')
      }

      const emulator = await createEmulator({
        service,
        port: options.port ?? 0,
        hostname: options.hostname ?? '127.0.0.1',
        ...(options.seed ? { seed: options.seed } : {}),
      })

      try {
        if (signal.aborted) {
          throw signal.reason instanceof Error ? signal.reason : new Error('Service startup aborted')
        }

        yield {
          url: emulator.url,
          reset: () => emulator.reset(),
        }
      } finally {
        await emulator.close()
      }
    },
  })
}

export const githubEmulator = createEmulatorService('github')
