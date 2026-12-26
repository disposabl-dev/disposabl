import { Field as OneField, Fieldset as OneFieldset, Form as OneForm } from 'one/ui'
import type { ComponentProps } from 'react'
import { cn, partClassName, type HostProps } from '../../lib/utils'
import { buttonVariants, type ButtonSize, type ButtonVariant } from './button'

export function Form<Values extends Record<string, unknown> = Record<string, unknown>>({
  className,
  ...props
}: ComponentProps<typeof OneForm.Root<Values>>) {
  return <OneForm.Root className={partClassName('flex flex-col gap-4', className)} {...props} />
}

export function FormSubmit({
  variant = 'default',
  size = 'default',
  className,
  ...props
}: Omit<ComponentProps<typeof OneForm.Submit>, 'size'> & {
  variant?: ButtonVariant
  size?: ButtonSize
}) {
  return (
    <OneForm.Submit
      className={partClassName(buttonVariants({ variant, size }), className)}
      {...props}
    />
  )
}

export function Field({ className, ...props }: ComponentProps<typeof OneField.Root>) {
  return <OneField.Root className={partClassName('flex flex-col gap-1.5', className)} {...props} />
}

export function FieldLabel({ className, ...props }: ComponentProps<typeof OneField.Label>) {
  return (
    <OneField.Label
      className={partClassName(
        'text-sm leading-none font-medium text-foreground data-[disabled]:opacity-50',
        className,
      )}
      {...props}
    />
  )
}

export function FieldDescription({
  className,
  ...props
}: ComponentProps<typeof OneField.Description>) {
  return (
    <OneField.Description
      className={partClassName('text-xs leading-relaxed text-muted-foreground', className)}
      {...props}
    />
  )
}

export function FieldError({ className, ...props }: ComponentProps<typeof OneField.Error>) {
  return (
    <OneField.Error
      className={partClassName('text-xs font-medium text-destructive', className)}
      {...props}
    />
  )
}

export function Fieldset({ className, ...props }: ComponentProps<typeof OneFieldset.Root>) {
  return (
    <OneFieldset.Root
      className={partClassName('flex flex-col gap-4 border-0 p-0', className)}
      {...props}
    />
  )
}

export function FieldsetLegend({ className, ...props }: ComponentProps<typeof OneFieldset.Legend>) {
  return (
    <OneFieldset.Legend
      className={partClassName('text-sm font-semibold text-foreground', className)}
      {...props}
    />
  )
}

export function Label({ className, ...props }: HostProps<'label'>) {
  return (
    <label
      className={cn(
        'text-sm leading-none font-medium text-foreground select-none peer-disabled:pointer-events-none peer-disabled:opacity-50',
        className,
      )}
      {...props}
    />
  )
}
