import { clsx, type ClassValue } from 'clsx'
import type { JSX } from 'one/jsx-runtime'
import { twMerge } from 'tailwind-merge'

export type HostProps<Tag extends keyof JSX.IntrinsicElements> = JSX.IntrinsicElements[Tag]

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export type PartClassName<State> = string | ((state: State) => string | undefined) | undefined

export function partClassName<State>(
  base: string,
  className?: PartClassName<State>,
): string | ((state: State) => string) {
  if (typeof className === 'function') {
    return (state: State) => cn(base, className(state))
  }
  return cn(base, className)
}
