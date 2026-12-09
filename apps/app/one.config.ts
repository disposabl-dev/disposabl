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
    app: {
      splash: {
        source: './public/splash.png',
        backgroundColor: '#F8F5EF',
        width: 200,
      },
      imagePicker: {
        camera: 'Take profile photos.',
      },
      android: {
        applicationId: 'dev.disposabl.one',
      },
    },
  },
} satisfies OneProjectOptions
