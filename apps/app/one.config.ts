import type { OneProjectOptions } from 'one'

export default {
  web: { defaultRenderMode: 'ssg' },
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
        camera: 'Take profile photos.',
      },
      updates: {
        url: 'https://patient-giraffe-483.convex.site/api/ota',
        runtimeVersion: '1.0',
      },
      ios: { bundleId: 'dev.disposabl.one' },
      android: { applicationId: 'dev.disposabl.one' },
    },
  },
} satisfies OneProjectOptions
