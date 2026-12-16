import type { OneProjectOptions } from 'one'
import { resolveApp } from '@disposabl/kit/one'
import project from '../../disposabl.json'

const { options } = resolveApp(project)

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
