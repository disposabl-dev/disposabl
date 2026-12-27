import { AlertDialog as OneAlertDialog } from 'one/ui'
import { Children, isValidElement, type ComponentProps, type ReactNode } from 'react'
import { cn, partClassName, type HostProps } from '../../lib/utils'
import { Button, buttonVariants } from './button'

const IS_NATIVE_ALERT = process.env.ONE_PLATFORM === 'ios' || process.env.ONE_PLATFORM === 'android'

export const AlertDialogTrigger = OneAlertDialog.Trigger

type NativeAlertAction = {
  key: string
  cancel?: boolean
  destructive?: boolean
  disabled?: boolean
  onClick?: ComponentProps<typeof OneAlertDialog.Close>['onClick']
  children: ReactNode
}

function collectText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(collectText).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) return collectText(node.props.children)
  return ''
}

export function extractNativeAlertParts(children: ReactNode): {
  title: string | null
  description: string | null
  actions: NativeAlertAction[]
} {
  const titles: string[] = []
  const descriptions: string[] = []
  const actions: NativeAlertAction[] = []

  const walk = (node: ReactNode, prefix: string) => {
    Children.forEach(node, (child, index) => {
      if (!isValidElement<Record<string, unknown>>(child)) return
      const key = `${prefix}-${child.key ?? index}`
      const props = child.props

      if (child.type === AlertDialogTitle || child.type === OneAlertDialog.Title) {
        const text = collectText(props.children as ReactNode).trim()
        if (text) titles.push(text)
        return
      }
      if (
        child.type === AlertDialogDescription ||
        child.type === OneAlertDialog.Description ||
        props.role === 'alert'
      ) {
        const text = collectText(props.children as ReactNode).trim()
        if (text) descriptions.push(text)
        return
      }
      if (child.type === AlertDialogCancel) {
        actions.push({
          key,
          cancel: true,
          disabled: Boolean(props.disabled),
          onClick: props.onClick as NativeAlertAction['onClick'],
          children: props.children as ReactNode,
        })
        return
      }
      if (child.type === AlertDialogAction || child.type === OneAlertDialog.Close) {
        actions.push({
          key,
          cancel: Boolean(props.cancel),
          destructive: Boolean(props.destructive),
          disabled: Boolean(props.disabled),
          onClick: props.onClick as NativeAlertAction['onClick'],
          children: props.children as ReactNode,
        })
        return
      }
      if (child.type === Button || child.type === 'button') {
        actions.push({
          key,
          destructive: props.variant === 'destructive',
          disabled: Boolean(props.disabled),
          onClick: props.onClick as NativeAlertAction['onClick'],
          children: props.children as ReactNode,
        })
        return
      }
      if (props.children !== undefined) {
        walk(props.children as ReactNode, key)
      }
    })
  }

  walk(children, 'a')

  return {
    title: titles.length > 0 ? titles.join(' ') : null,
    description: descriptions.length > 0 ? descriptions.join('\n\n') : null,
    actions,
  }
}

function buildNativePopup(
  popupProps: ComponentProps<typeof OneAlertDialog.Popup>,
  key?: string | number | null,
) {
  const { children, ...rest } = popupProps
  const { title, description, actions } = extractNativeAlertParts(children)
  return (
    <OneAlertDialog.Popup key={key ?? undefined} {...rest}>
      {title ? <OneAlertDialog.Title>{title}</OneAlertDialog.Title> : null}
      {description ? <OneAlertDialog.Description>{description}</OneAlertDialog.Description> : null}
      {actions.length > 0 ? (
        actions.map((action) => (
          <OneAlertDialog.Close
            key={action.key}
            cancel={action.cancel || undefined}
            destructive={action.destructive || undefined}
            disabled={action.disabled || undefined}
            onClick={action.onClick}
          >
            {action.children}
          </OneAlertDialog.Close>
        ))
      ) : (
        <OneAlertDialog.Close cancel>OK</OneAlertDialog.Close>
      )}
    </OneAlertDialog.Popup>
  )
}

export function AlertDialog({ children, ...props }: ComponentProps<typeof OneAlertDialog.Root>) {
  if (!IS_NATIVE_ALERT) {
    return <OneAlertDialog.Root {...props}>{children}</OneAlertDialog.Root>
  }

  const normalized = Children.map(children, (child) => {
    if (isValidElement<ComponentProps<typeof OneAlertDialog.Popup>>(child)) {
      if (child.type === AlertDialogContent || child.type === OneAlertDialog.Popup) {
        return buildNativePopup(child.props, child.key)
      }
    }
    return child
  })

  return <OneAlertDialog.Root {...props}>{normalized}</OneAlertDialog.Root>
}

export function AlertDialogContent({
  className,
  children,
  ...props
}: ComponentProps<typeof OneAlertDialog.Popup>) {
  if (IS_NATIVE_ALERT) {
    return buildNativePopup({ className, children, ...props })
  }

  return (
    <OneAlertDialog.Viewport className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <OneAlertDialog.Backdrop className="fixed inset-0 bg-[light-dark(rgba(16,26,50,0.4),rgba(1,7,22,0.68))] opacity-100 transition-opacity duration-150 ease-out starting:opacity-0 data-[closed]:opacity-0 motion-reduce:transition-none" />
      <OneAlertDialog.Popup
        className={partClassName(
          'relative z-10 flex w-[min(420px,100%)] flex-col gap-4 rounded-xl border border-border bg-card p-6 text-card-foreground shadow-xl outline-none transition-[opacity,scale,transform] duration-150 ease-out starting:scale-[0.97] starting:opacity-0 data-[closed]:scale-[0.97] data-[closed]:opacity-0 motion-reduce:transition-none',
          className,
        )}
        {...props}
      >
        {children}
      </OneAlertDialog.Popup>
    </OneAlertDialog.Viewport>
  )
}

export function AlertDialogHeader({ className, ...props }: HostProps<'div'>) {
  return <div className={cn('flex flex-col gap-1.5 text-left', className)} {...props} />
}

export function AlertDialogFooter({ className, ...props }: HostProps<'div'>) {
  return (
    <div
      className={cn('flex flex-col-reverse gap-2 sm:flex-row sm:justify-end', className)}
      {...props}
    />
  )
}

export function AlertDialogTitle({
  className,
  ...props
}: ComponentProps<typeof OneAlertDialog.Title>) {
  return (
    <OneAlertDialog.Title
      className={partClassName(
        'm-0 text-lg leading-tight font-semibold tracking-tight text-card-foreground',
        className,
      )}
      {...props}
    />
  )
}

export function AlertDialogDescription({
  className,
  ...props
}: ComponentProps<typeof OneAlertDialog.Description>) {
  return (
    <OneAlertDialog.Description
      className={partClassName('m-0 text-sm leading-relaxed text-muted-foreground', className)}
      {...props}
    />
  )
}

export function AlertDialogAction({
  className,
  destructive,
  ...props
}: ComponentProps<typeof OneAlertDialog.Close>) {
  return (
    <OneAlertDialog.Close
      destructive={destructive}
      className={partClassName(
        buttonVariants({ variant: destructive ? 'destructive' : 'default' }),
        className,
      )}
      {...props}
    />
  )
}

export function AlertDialogCancel({
  className,
  ...props
}: ComponentProps<typeof OneAlertDialog.Close>) {
  return (
    <OneAlertDialog.Close
      cancel
      className={partClassName(buttonVariants({ variant: 'outline' }), className)}
      {...props}
    />
  )
}
