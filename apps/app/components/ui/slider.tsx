import { Slider as OneSlider } from 'one/ui'
import type { ComponentProps } from 'react'
import { partClassName } from '../../lib/utils'

export type SliderProps = ComponentProps<typeof OneSlider.Root>
export type SliderValueProps = ComponentProps<typeof OneSlider.Value>

export function Slider({ className, children, value, defaultValue, ...props }: SliderProps) {
  const thumbCount = Array.isArray(value)
    ? value.length
    : Array.isArray(defaultValue)
      ? defaultValue.length
      : 1

  return (
    <OneSlider.Root
      value={value}
      defaultValue={defaultValue}
      className={partClassName(
        'relative flex w-full touch-none items-center select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[orientation=vertical]:h-44 data-[orientation=vertical]:w-auto data-[orientation=vertical]:flex-col',
        className,
      )}
      {...props}
    >
      {children ?? (
        <OneSlider.Control className="relative flex w-full items-center py-2 data-[orientation=vertical]:h-full data-[orientation=vertical]:w-auto data-[orientation=vertical]:flex-col data-[orientation=vertical]:px-2 data-[orientation=vertical]:py-0">
          <OneSlider.Track className="relative h-1.5 w-full grow overflow-hidden rounded-full bg-muted data-[orientation=vertical]:h-full data-[orientation=vertical]:w-1.5">
            <OneSlider.Indicator className="absolute h-full rounded-full bg-primary data-[orientation=vertical]:w-full" />
          </OneSlider.Track>
          {Array.from({ length: thumbCount }, (_, index) => (
            <OneSlider.Thumb
              key={index}
              index={index}
              className="block h-5 w-5 cursor-pointer rounded-full border-2 border-primary bg-background shadow-sm transition-transform focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            />
          ))}
        </OneSlider.Control>
      )}
    </OneSlider.Root>
  )
}

export function SliderValue({ className, ...props }: SliderValueProps) {
  return (
    <OneSlider.Value
      className={partClassName('text-xs text-muted-foreground tabular-nums', className)}
      {...props}
    />
  )
}
