import type { OneProjectOptions } from 'one'

export default {
  // SPA: the chat is fully client-rendered (Convex over WebSocket), and
  // Convex static hosting falls back to index.html for extension-less
  // paths, so deep links like /threads/:id work without a server.
  web: { defaultRenderMode: 'spa' },
  app: {
    name: 'Disposabl',
    scheme: 'disposabl',
    icon: {
      source: './public/app-icon.png',
      backgroundColor: '#F8F5EF',
    },
  },
  native: {
    reactNative: false,
    app: {
      splash: {
        source: './public/splash.png',
        backgroundColor: '#F8F5EF',
        width: 200,
      },
      imagePicker: {
        camera: 'Attach a photo to your build prompt.',
      },
      speech: {
        microphone: 'Use your microphone to dictate a build prompt.',
        recognition: 'Turn your speech into editable text for your app or game.',
      },
      updates: {
        url: 'https://patient-giraffe-483.convex.site/ota',
        runtimeVersion: '1.1',
      },
      ios: { bundleId: 'dev.disposabl.one' },
      android: { applicationId: 'dev.disposabl.one' },
    },
  },
} satisfies OneProjectOptions
