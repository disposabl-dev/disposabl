import { defineDesktop } from 'one/desktop'

export default defineDesktop({
  windows: {
    main: {
      route: '/',
      title: 'Disposabl',
      size: [1280, 840],
      snap: 12,
    },
  },
})
