import { defineDesktop } from 'one/desktop'
import commands from './_commands'

export default defineDesktop({
  lastWindowClosed: 'platform',
  commands,
  windows: {
    main: {
      route: '/',
      title: 'Disposabl',
      size: [1280, 840],
      minSize: [900, 620],
      restore: true,
      titleBar: 'unifiedCompact',
      snap: 12,
    },
  },
  menu: [
    {
      label: 'File',
      items: ['app.new', 'apps.search', '-', 'nav.settings', '-', 'standard:close'],
    },
    {
      label: 'Edit',
      items: ['standard:edit'],
    },
    {
      label: 'View',
      items: ['view.sidebar', 'view.split', '-', 'standard:view'],
    },
    {
      label: 'Navigate',
      items: ['nav.chat', 'nav.apps', 'nav.guides'],
    },
    {
      label: 'Window',
      items: ['standard:window'],
    },
  ],
})
