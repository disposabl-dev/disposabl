import { project } from '../../features'
import { macOS } from 'one/macos'
import { Dialog } from 'one/ui'
import type { PanelProps } from './Native'

export { Slot as Layout } from 'one'

if (project.platforms?.includes('macos')) {
  void import('@disposabl/kit/macos').then(({ AppMenu }) => AppMenu.install())
}

export function Panel({ title, description, error, children }: PanelProps) {
  return (
    <macOS.Form>
      <macOS.FormSection header={title} footer={description}>
        {children}
      </macOS.FormSection>
      {error && <macOS.FormSection footer={error} />}
    </macOS.Form>
  )
}

export const Close = Dialog.Close
