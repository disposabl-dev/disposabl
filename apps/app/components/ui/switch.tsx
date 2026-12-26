import { Switch as OneSwitch } from 'one/ui'
import type { ComponentProps } from 'react'
import { partClassName } from '../../lib/utils'

export type SwitchProps = ComponentProps<typeof OneSwitch.Root>

export function Switch({ className, children, ...props }: SwitchProps) {
  return (
    <OneSwitch.Root
      className={partClassName(
        'inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent bg-input p-0.5 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 data-[checked]:bg-primary',
        className,
      )}
      {...props}
    >
      {children ?? (
        <OneSwitch.Thumb className="pointer-events-none block h-5 w-5 rounded-full bg-background shadow-sm transition-transform data-[checked]:translate-x-5" />
      )}
    </OneSwitch.Root>
  )
}

export const SwitchRoot = OneSwitch.Root
export const SwitchThumb = OneSwitch.Thumb
