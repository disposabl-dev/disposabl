import { defineCommands } from 'one'

export default defineCommands({
  'app.new': { label: 'New App', shortcut: 'Mod+N' },
  'view.sidebar': { label: 'Toggle Sidebar', shortcut: 'Mod+\\' },
  'view.split': { label: 'Toggle Live Preview', shortcut: 'Mod+.' },
  'nav.chat': { label: 'Chat', shortcut: 'Mod+1' },
  'nav.apps': { label: 'Apps', shortcut: 'Mod+2' },
  'nav.guides': { label: 'Guides', shortcut: 'Mod+3' },
  'apps.search': { label: 'Find App', shortcut: 'Mod+K' },
  'nav.settings': { label: 'Settings…', shortcut: 'Mod+,' },
})
