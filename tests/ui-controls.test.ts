import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import {
  act,
  createContext,
  createElement as h,
  useContext,
  useState,
  type ReactNode,
} from '../apps/app/node_modules/react'
import { createRoot, type Root } from '../apps/app/node_modules/react-dom/client'
import { BarChart, DonutChart, HeatmapChart, LineChart } from '../apps/app/components/ui/chart'

type StateClassName = string | ((state: { open: boolean }) => string | undefined) | undefined

function resolveStateClass(className: StateClassName, open: boolean): string | undefined {
  return typeof className === 'function' ? className({ open }) : className
}

const AccordionRootCtx = createContext<{
  openItem: string | null
  toggle: (value: string) => void
}>({ openItem: null, toggle: () => {} })

const AccordionItemCtx = createContext<string>('')

const CollapsibleCtx = createContext<{
  open: boolean
  toggle: () => void
}>({ open: false, toggle: () => {} })

const DialogCtx = createContext<{
  open: boolean
  onOpenChange?: (open: boolean) => void
}>({ open: false })

const noopComponent = () => null

mock.module('one/ui', () => ({
  AlertDialog: {
    Root: noopComponent,
    Trigger: noopComponent,
    Viewport: noopComponent,
    Backdrop: noopComponent,
    Popup: noopComponent,
    Title: noopComponent,
    Description: noopComponent,
    Close: noopComponent,
  },
  Button: ({
    className,
    disabled,
    children,
    ...rest
  }: {
    className?: string | ((state: { disabled: boolean }) => string | undefined)
    disabled?: boolean
    children?: ReactNode
    [key: string]: unknown
  }) =>
    h(
      'button',
      {
        type: 'button',
        disabled: Boolean(disabled),
        className: typeof className === 'function' ? className({ disabled: Boolean(disabled) }) : className,
        ...rest,
      },
      children,
    ),
  Dialog: {
    Root: ({
      open = false,
      onOpenChange,
      children,
    }: {
      open?: boolean
      onOpenChange?: (open: boolean) => void
      children?: ReactNode
    }) =>
      h(DialogCtx.Provider, { value: { open, onOpenChange } }, open ? children : null),
    Trigger: ({ children, ...rest }: { children?: ReactNode; [key: string]: unknown }) => {
      const { onOpenChange } = useContext(DialogCtx)
      return h('button', { type: 'button', onClick: () => onOpenChange?.(true), ...rest }, children)
    },
    Viewport: ({
      keepMounted: _keepMounted,
      children,
      ...rest
    }: {
      keepMounted?: boolean
      children?: ReactNode
      [key: string]: unknown
    }) => h('div', { 'data-dialog-viewport': '', ...rest }, children),
    Backdrop: ({ ...rest }: { [key: string]: unknown }) => h('div', rest),
    Popup: ({
      className,
      children,
      ...rest
    }: {
      className?: string | ((state: { open: boolean }) => string | undefined)
      children?: ReactNode
      [key: string]: unknown
    }) =>
      h(
        'div',
        {
          role: 'dialog',
          className: typeof className === 'function' ? className({ open: true }) : className,
          ...rest,
        },
        children,
      ),
    Title: ({
      className,
      children,
      ...rest
    }: {
      className?: string | ((state: { open: boolean }) => string | undefined)
      children?: ReactNode
      [key: string]: unknown
    }) =>
      h(
        'h2',
        {
          className: typeof className === 'function' ? className({ open: true }) : className,
          ...rest,
        },
        children,
      ),
    Description: ({
      className,
      children,
      ...rest
    }: {
      className?: string | ((state: { open: boolean }) => string | undefined)
      children?: ReactNode
      [key: string]: unknown
    }) =>
      h(
        'p',
        {
          className: typeof className === 'function' ? className({ open: true }) : className,
          ...rest,
        },
        children,
      ),
    Close: ({ children, ...rest }: { children?: ReactNode; [key: string]: unknown }) => {
      const { onOpenChange } = useContext(DialogCtx)
      return h('button', { type: 'button', onClick: () => onOpenChange?.(false), ...rest }, children)
    },
    useDialogPresentation: () => 'modal',
    useDialogScrollIntoView: () => {},
  },
  Accordion: {
    Root: ({
      defaultValue,
      className,
      children,
      ...rest
    }: {
      defaultValue?: string[]
      className?: StateClassName
      children?: ReactNode
      [key: string]: unknown
    }) => {
      const [openItem, setOpenItem] = useState<string | null>(defaultValue?.[0] ?? null)
      return h(
        AccordionRootCtx.Provider,
        {
          value: {
            openItem,
            toggle: (value: string) => setOpenItem((prev) => (prev === value ? null : value)),
          },
        },
        h(
          'div',
          {
            className: resolveStateClass(className, openItem !== null),
            ...rest,
          },
          children,
        ),
      )
    },
    Item: ({
      value,
      className,
      children,
      ...rest
    }: {
      value: string
      className?: StateClassName
      children?: ReactNode
      [key: string]: unknown
    }) => {
      const { openItem } = useContext(AccordionRootCtx)
      const open = openItem === value
      return h(
        AccordionItemCtx.Provider,
        { value },
        h(
          'div',
          {
            'data-open': open ? '' : undefined,
            'data-closed': !open ? '' : undefined,
            className: resolveStateClass(className, open),
            ...rest,
          },
          children,
        ),
      )
    },
    Header: ({ children, ...rest }: { children?: ReactNode; [key: string]: unknown }) =>
      h('h3', rest, children),
    Trigger: ({
      className,
      children,
      ...rest
    }: {
      className?: StateClassName
      children?: ReactNode
      [key: string]: unknown
    }) => {
      const { openItem, toggle } = useContext(AccordionRootCtx)
      const value = useContext(AccordionItemCtx)
      const open = openItem === value
      return h(
        'button',
        {
          type: 'button',
          'aria-expanded': open,
          'data-open': open ? '' : undefined,
          'data-closed': !open ? '' : undefined,
          className: resolveStateClass(className, open),
          onClick: () => toggle(value),
          ...rest,
        },
        children,
      )
    },
    Panel: ({
      className,
      children,
      ...rest
    }: {
      className?: StateClassName
      children?: ReactNode
      [key: string]: unknown
    }) => {
      const { openItem } = useContext(AccordionRootCtx)
      const value = useContext(AccordionItemCtx)
      const open = openItem === value
      return h(
        'div',
        {
          role: 'region',
          hidden: !open,
          'data-open': open ? '' : undefined,
          'data-closed': !open ? '' : undefined,
          className: resolveStateClass(className, open),
          ...rest,
        },
        children,
      )
    },
  },
  Collapsible: {
    Root: ({
      defaultOpen = false,
      className,
      children,
      ...rest
    }: {
      defaultOpen?: boolean
      className?: StateClassName
      children?: ReactNode
      [key: string]: unknown
    }) => {
      const [open, setOpen] = useState(defaultOpen)
      return h(
        CollapsibleCtx.Provider,
        { value: { open, toggle: () => setOpen((prev) => !prev) } },
        h(
          'div',
          {
            'data-open': open ? '' : undefined,
            'data-closed': !open ? '' : undefined,
            className: resolveStateClass(className, open),
            ...rest,
          },
          children,
        ),
      )
    },
    Trigger: ({
      className,
      children,
      ...rest
    }: {
      className?: StateClassName
      children?: ReactNode
      [key: string]: unknown
    }) => {
      const { open, toggle } = useContext(CollapsibleCtx)
      return h(
        'button',
        {
          type: 'button',
          'aria-expanded': open,
          'data-open': open ? '' : undefined,
          'data-closed': !open ? '' : undefined,
          className: resolveStateClass(className, open),
          onClick: toggle,
          ...rest,
        },
        children,
      )
    },
    Panel: ({
      className,
      children,
      ...rest
    }: {
      className?: StateClassName
      children?: ReactNode
      [key: string]: unknown
    }) => {
      const { open } = useContext(CollapsibleCtx)
      return h(
        'div',
        {
          role: 'region',
          hidden: !open,
          'data-open': open ? '' : undefined,
          'data-closed': !open ? '' : undefined,
          className: resolveStateClass(className, open),
          ...rest,
        },
        children,
      )
    },
  },
}))

const { Accordion, AccordionContent, AccordionItem, AccordionTrigger } =
  await import('../apps/app/components/ui/accordion')
const {
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  extractNativeAlertParts,
} = await import('../apps/app/components/ui/alert-dialog')
const { Button } = await import('../apps/app/components/ui/button')
const { Collapsible, CollapsibleContent, CollapsibleTrigger } =
  await import('../apps/app/components/ui/collapsible')
const { DateField: AndroidDateField, clampDateToRange, isDateWithinRange, stepTimeField } =
  await import('../apps/app/components/ui/date-field.android')

const GLOBAL_KEYS = [
  'window',
  'document',
  'navigator',
  'HTMLElement',
  'SVGElement',
  'Element',
  'Node',
  'Event',
  'MouseEvent',
  'IS_REACT_ACT_ENVIRONMENT',
] as const

describe('Rendered UI chart & disclosure controls', () => {
  let domWindow: Window
  let container: HTMLDivElement
  let root: Root
  const savedGlobals = new Map<string, unknown>()

  beforeEach(() => {
    domWindow = new Window()
    const g = globalThis as Record<string, unknown>
    for (const key of GLOBAL_KEYS) {
      savedGlobals.set(key, g[key])
    }
    g.window = domWindow
    g.document = domWindow.document
    g.navigator = domWindow.navigator
    g.HTMLElement = domWindow.HTMLElement
    g.SVGElement = domWindow.SVGElement
    g.Element = domWindow.Element
    g.Node = domWindow.Node
    g.Event = domWindow.Event
    g.MouseEvent = domWindow.MouseEvent
    g.IS_REACT_ACT_ENVIRONMENT = true

    container = domWindow.document.createElement('div')
    domWindow.document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    await domWindow.happyDOM.close()
    const g = globalThis as Record<string, unknown>
    for (const key of GLOBAL_KEYS) {
      const prev = savedGlobals.get(key)
      if (prev === undefined) delete g[key]
      else g[key] = prev
    }
    savedGlobals.clear()
  })

  async function renderNode(node: ReactNode) {
    await act(async () => {
      root.render(node)
    })
  }

  async function click(el: Element) {
    await act(async () => {
      el.dispatchEvent(new domWindow.MouseEvent('click', { bubbles: true }))
    })
  }

  test('BarChart selects samples, updates readout and opacity, locks RTL inspector direction, and resets cleanly', async () => {
    await renderNode(
      h(BarChart, {
        title: 'Weekly signups',
        data: [
          { label: 'Mon', value: 12 },
          { label: 'Tue', value: 48 },
          { label: 'Wed', value: 30 },
        ],
      }),
    )

    const inspector = container.querySelector('[role="group"][aria-label="Inspect bar"]')
    expect(inspector?.getAttribute('dir')).toBe('ltr')

    const readout = container.querySelector('[aria-live="polite"]')
    expect(readout?.textContent).toContain('90')
    expect(readout?.textContent).toContain('3 periods')

    const resetBtn = container.querySelector(
      'button[aria-label="Clear selected bar"]',
    ) as HTMLButtonElement
    const nextBtn = container.querySelector('button[aria-label="Next bar"]') as HTMLButtonElement
    expect(resetBtn.disabled).toBe(true)

    await click(nextBtn)
    expect(readout?.textContent).toContain('Mon')
    expect(readout?.textContent).toContain('12')
    expect(resetBtn.disabled).toBe(false)

    const barRects = Array.from(container.querySelectorAll('svg rect[fill="currentColor"]'))
    expect(barRects).toHaveLength(3)
    expect(barRects[0]?.getAttribute('opacity')).toBe('1')
    expect(barRects[1]?.getAttribute('opacity')).toBe('0.28')

    await click(barRects[1]!.parentElement!)
    expect(readout?.textContent).toContain('Tue')
    expect(readout?.textContent).toContain('48')
    expect(barRects[0]?.getAttribute('opacity')).toBe('0.28')
    expect(barRects[1]?.getAttribute('opacity')).toBe('1')

    await click(resetBtn)
    expect(readout?.textContent).toContain('90')
    expect(readout?.textContent).toContain('3 periods')
    expect(resetBtn.disabled).toBe(true)
    expect(barRects.every((r) => r.getAttribute('opacity') === '1')).toBe(true)
  })

  test('LineChart updates period readout on selection and clears on Reset', async () => {
    await renderNode(
      h(LineChart, {
        title: 'Active sessions',
        labels: ['W1', 'W2', 'W3'],
        series: [{ id: 'web', label: 'Web', values: [10, 25, 40] }],
      }),
    )

    const readout = container.querySelector('[aria-live="polite"]')
    const nextBtn = container.querySelector('button[aria-label="Next period"]') as HTMLButtonElement
    const resetBtn = container.querySelector(
      'button[aria-label="Clear selected period"]',
    ) as HTMLButtonElement

    expect(readout?.textContent).toContain('40')
    expect(readout?.textContent).toContain('W3')
    expect(resetBtn.disabled).toBe(true)

    await click(nextBtn)
    expect(readout?.textContent).toContain('10')
    expect(readout?.textContent).toContain('W1')
    expect(resetBtn.disabled).toBe(false)

    await click(nextBtn)
    expect(readout?.textContent).toContain('25')
    expect(readout?.textContent).toContain('W2')

    await click(resetBtn)
    expect(readout?.textContent).toContain('40')
    expect(readout?.textContent).toContain('W3')
    expect(resetBtn.disabled).toBe(true)
  })

  test('DonutChart updates center readout and slice opacity on selection and clears when toggled off', async () => {
    await renderNode(
      h(DonutChart, {
        title: 'Storage split',
        totalLabel: 'Total',
        data: [
          { label: 'Media', value: 75 },
          { label: 'Logs', value: 25 },
        ],
      }),
    )

    const center = container.querySelector('[aria-live="polite"]')
    const slices = Array.from(container.querySelectorAll('svg circle[stroke-dasharray]'))
    const legendButtons = Array.from(container.querySelectorAll('button[aria-pressed]'))
    expect(slices).toHaveLength(2)
    expect(legendButtons).toHaveLength(2)
    expect(center?.textContent).toContain('100')
    expect(center?.textContent).toContain('Total')

    await click(slices[1]!)
    expect(center?.textContent).toContain('25')
    expect(center?.textContent).toContain('Logs (25%)')
    expect(slices[0]?.getAttribute('opacity')).toBe('0.28')
    expect(slices[1]?.getAttribute('opacity')).toBe('1')
    expect(legendButtons[1]?.getAttribute('aria-pressed')).toBe('true')

    await click(legendButtons[1]!)
    expect(center?.textContent).toContain('100')
    expect(center?.textContent).toContain('Total')
    expect(legendButtons[1]?.getAttribute('aria-pressed')).toBe('false')
    expect(slices.every((s) => s.getAttribute('opacity') === '1')).toBe(true)
  })

  test('HeatmapChart updates readout on cell click and clears on Reset', async () => {
    await renderNode(
      h(HeatmapChart, {
        title: 'Deploys',
        cells: [
          { label: 'Dec 25', value: 2 },
          { label: 'Dec 26', value: 5 },
        ],
      }),
    )

    const readout = container.querySelector('[aria-live="polite"]')
    const resetBtn = container.querySelector(
      'button[aria-label="Clear selected day"]',
    ) as HTMLButtonElement
    const cells = Array.from(container.querySelectorAll('svg rect[rx="3"]'))
    expect(cells).toHaveLength(2)
    expect(readout?.textContent).toContain('7')
    expect(resetBtn.disabled).toBe(true)

    await click(cells[1]!)
    expect(readout?.textContent).toContain('Dec 26')
    expect(readout?.textContent).toContain('5')
    expect(resetBtn.disabled).toBe(false)

    await click(resetBtn)
    expect(readout?.textContent).toContain('7')
    expect(readout?.textContent).not.toContain('Dec 26')
    expect(resetBtn.disabled).toBe(true)
  })

  test('Accordion opens, closes, routes string className to inner content, and forwards function className to Panel', async () => {
    await renderNode(
      h(
        Accordion,
        null,
        h(
          AccordionItem,
          { value: 'a' },
          h(AccordionTrigger, null, 'Details'),
          h(AccordionContent, { className: 'pb-0 text-foreground' }, 'Inner details'),
        ),
        h(
          AccordionItem,
          { value: 'b' },
          h(AccordionTrigger, null, 'Dynamic'),
          h(
            AccordionContent,
            {
              className: ({ open }: { open: boolean }) => (open ? 'panel-open' : 'panel-closed'),
            },
            'Dynamic details',
          ),
        ),
      ),
    )

    const triggers = Array.from(container.querySelectorAll('button'))
    const panels = Array.from(container.querySelectorAll('[role="region"]'))
    expect(panels).toHaveLength(2)

    const panelA = panels[0] as HTMLElement
    const panelB = panels[1] as HTMLElement

    expect(panelA.hidden).toBe(true)
    expect(panelA.hasAttribute('data-closed')).toBe(true)
    expect(panelA.className).toContain('grid')
    expect(panelA.className).toContain('transition-discrete')
    expect(panelA.className).toContain('data-[closed]:invisible')
    expect(panelA.className).not.toContain('pb-0')

    const innerA = panelA.firstElementChild?.firstElementChild as HTMLElement
    expect(innerA.className).toContain('pb-0')
    expect(innerA.className).toContain('text-foreground')
    expect(innerA.className).not.toContain('pb-4')
    expect(innerA.className).not.toContain('text-muted-foreground')

    expect(panelB.className).toContain('panel-closed')

    await click(triggers[0]!)
    expect(panelA.hidden).toBe(false)
    expect(panelA.hasAttribute('data-open')).toBe(true)
    expect(panelA.hasAttribute('data-closed')).toBe(false)

    await click(triggers[0]!)
    expect(panelA.hidden).toBe(true)
    expect(panelA.hasAttribute('data-closed')).toBe(true)

    await click(triggers[1]!)
    expect(panelB.hidden).toBe(false)
    expect(panelB.className).toContain('panel-open')
  })

  test('Collapsible opens, closes, and keeps string className inside the collapsible wrapper', async () => {
    await renderNode(
      h(
        Collapsible,
        null,
        h(CollapsibleTrigger, null, 'Permissions'),
        h(CollapsibleContent, { className: 'pt-2.5' }, 'Scope list'),
      ),
    )

    const trigger = container.querySelector('button')!
    const panel = container.querySelector('[role="region"]') as HTMLElement
    expect(panel.hidden).toBe(true)
    expect(panel.hasAttribute('data-closed')).toBe(true)
    expect(panel.className).toContain('grid')
    expect(panel.className).not.toContain('pt-2.5')

    const overflowBox = panel.firstElementChild as HTMLElement
    expect(overflowBox.className).toContain('min-h-0')
    expect(overflowBox.className).toContain('overflow-hidden')
    const innerContent = overflowBox.firstElementChild as HTMLElement
    expect(innerContent.className).toContain('pt-2.5')

    await click(trigger)
    expect(panel.hidden).toBe(false)
    expect(panel.hasAttribute('data-open')).toBe(true)

    await click(trigger)
    expect(panel.hidden).toBe(true)
    expect(panel.hasAttribute('data-closed')).toBe(true)
  })

  test('extractNativeAlertParts flattens wrapped titles, descriptions, alerts, and Button actions', () => {
    const onCancel = () => {}
    const onDelete = () => {}
    const extracted = extractNativeAlertParts([
      h(
        AlertDialogHeader,
        { key: 'h' },
        h(AlertDialogTitle, null, 'Delete account?'),
        h(AlertDialogDescription, null, 'This cannot be undone.'),
      ),
      h('p', { key: 'e', role: 'alert' }, 'Request failed'),
      h(
        AlertDialogFooter,
        { key: 'f' },
        h(AlertDialogCancel, { onClick: onCancel }, 'Cancel'),
        h(AlertDialogAction, { destructive: true, onClick: onDelete }, 'Delete'),
        h(Button, { variant: 'destructive', onClick: onDelete }, 'Confirm'),
      ),
    ])
    expect(extracted.title).toBe('Delete account?')
    expect(extracted.description).toBe('This cannot be undone.\n\nRequest failed')
    expect(extracted.actions).toHaveLength(3)
    expect(extracted.actions[0]).toMatchObject({ cancel: true, onClick: onCancel })
    expect(extracted.actions[1]).toMatchObject({ destructive: true, onClick: onDelete })
    expect(extracted.actions[2]).toMatchObject({ destructive: true, onClick: onDelete })
  })

  test('Android DateField range, clamping, and time-stepping helpers honor bounds and wrap cleanly', () => {
    const minDate = new Date(2026, 11, 10, 9, 30, 0)
    const maxDate = new Date(2026, 11, 20, 17, 0, 0)
    expect(isDateWithinRange(new Date(2026, 11, 9, 23, 59), 'date', minDate, maxDate)).toBe(false)
    expect(isDateWithinRange(new Date(2026, 11, 10, 0, 0), 'date', minDate, maxDate)).toBe(true)
    expect(isDateWithinRange(new Date(2026, 11, 20, 23, 59), 'date', minDate, maxDate)).toBe(true)
    expect(isDateWithinRange(new Date('invalid'), 'date', minDate, maxDate)).toBe(false)
    expect(isDateWithinRange(new Date(2026, 11, 15), 'date', maxDate, minDate)).toBe(false)
    expect(clampDateToRange(new Date(2026, 11, 1, 12, 0), 'date', minDate, maxDate).getDate()).toBe(
      10,
    )
    expect(
      clampDateToRange(new Date(2026, 11, 28, 12, 0), 'date', minDate, maxDate).getDate(),
    ).toBe(20)
    expect(
      clampDateToRange(new Date(2026, 11, 10, 8, 0), 'datetime-local', minDate, maxDate).getTime(),
    ).toBe(minDate.getTime())

    const minTime = new Date(2000, 0, 1, 9, 30, 0)
    const maxTime = new Date(2000, 0, 1, 17, 0, 0)
    expect(isDateWithinRange(new Date(2026, 11, 27, 9, 29), 'time', minTime, maxTime)).toBe(false)
    expect(isDateWithinRange(new Date(2026, 11, 27, 14, 15), 'time', minTime, maxTime)).toBe(true)
    const clampedTime = clampDateToRange(new Date(2026, 11, 27, 7, 10), 'time', minTime, maxTime)
    expect(clampedTime.getHours()).toBe(9)
    expect(clampedTime.getMinutes()).toBe(30)

    const midnight = new Date(2026, 6, 15, 0, 0, 42)
    expect(stepTimeField(midnight, 'hour', -1).getHours()).toBe(23)
    expect(stepTimeField(midnight, 'hour', -1).getSeconds()).toBe(0)
    expect(stepTimeField(midnight, 'minute', -1).getMinutes()).toBe(59)
    expect(stepTimeField(new Date(2026, 6, 15, 10, 59, 12), 'minute', 1).getMinutes()).toBe(0)
  })

  test('Android DateField opens, labels calendar days, cancels, commits, enforces bounds, and stays closed after disable/readOnly', async () => {
    const committed: Array<Date | null> = []
    const defaultDate = new Date(2026, 11, 15, 10, 30, 0)
    const minDate = new Date(2026, 11, 10, 9, 30, 0)
    const maxDate = new Date(2026, 11, 20, 17, 0, 0)

    await renderNode(
      h(AndroidDateField, {
        'data-testid': 'android-date',
        'aria-label': 'Event date',
        defaultValue: defaultDate,
        min: minDate,
        max: maxDate,
        onValueChange: (next: Date | null) => committed.push(next),
      }),
    )

    const trigger = container.querySelector('[data-testid="android-date"]') as HTMLButtonElement
    expect(trigger).not.toBeNull()
    expect(container.querySelector('[role="dialog"]')).toBeNull()

    // Open picker, verify localized full-date aria-label and disabled out-of-range days, then Cancel
    await click(trigger)
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()

    const expectedDay18Label = new Intl.DateTimeFormat(undefined, { dateStyle: 'full' }).format(
      new Date(2026, 11, 18),
    )
    const day18 = container.querySelector(
      `button[aria-label="${expectedDay18Label}"]`,
    ) as HTMLButtonElement
    expect(day18).not.toBeNull()
    expect(day18.disabled).toBe(false)

    const expectedDay5Label = new Intl.DateTimeFormat(undefined, { dateStyle: 'full' }).format(
      new Date(2026, 11, 5),
    )
    const day5 = container.querySelector(
      `button[aria-label="${expectedDay5Label}"]`,
    ) as HTMLButtonElement
    expect(day5?.disabled).toBe(true)

    await click(day18)
    const cancelBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Cancel',
    ) as HTMLButtonElement
    await click(cancelBtn)
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(committed).toHaveLength(0)

    // Re-open, select Dec 18, and commit with Done
    await click(trigger)
    const day18Again = container.querySelector(
      `button[aria-label="${expectedDay18Label}"]`,
    ) as HTMLButtonElement
    await click(day18Again)
    const doneBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Done',
    ) as HTMLButtonElement
    await click(doneBtn)
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(committed).toHaveLength(1)
    expect(committed[0]?.getDate()).toBe(18)

    // Controlled value remains driven by prop and disabled/readOnly closes without spontaneously re-opening
    const controlled = new Date(2026, 11, 12, 9, 30, 0)
    const controlledCalls: Array<Date | null> = []
    await renderNode(
      h(AndroidDateField, {
        type: 'datetime-local',
        'data-testid': 'controlled-dt',
        value: controlled,
        min: minDate,
        max: maxDate,
        onValueChange: (next: Date | null) => controlledCalls.push(next),
      }),
    )

    const dtTrigger = container.querySelector('[data-testid="controlled-dt"]') as HTMLButtonElement
    await click(dtTrigger)
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()

    // Step below min time on min day -> Done disables
    const expectedDay10Label = new Intl.DateTimeFormat(undefined, { dateStyle: 'full' }).format(
      new Date(2026, 11, 10),
    )
    const day10 = container.querySelector(
      `button[aria-label="${expectedDay10Label}"]`,
    ) as HTMLButtonElement
    await click(day10)
    const decMinute = container.querySelector(
      'button[aria-label="Decrease minute"]',
    ) as HTMLButtonElement
    await click(decMinute)
    const dtDone = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Done',
    ) as HTMLButtonElement
    expect(dtDone.disabled).toBe(true)

    // Flipping disabled true hides the sheet, and flipping back to false does not re-open it
    await renderNode(
      h(AndroidDateField, {
        type: 'datetime-local',
        'data-testid': 'controlled-dt',
        value: controlled,
        min: minDate,
        max: maxDate,
        disabled: true,
        onValueChange: (next: Date | null) => controlledCalls.push(next),
      }),
    )
    expect(container.querySelector('[role="dialog"]')).toBeNull()

    await renderNode(
      h(AndroidDateField, {
        type: 'datetime-local',
        'data-testid': 'controlled-dt',
        value: controlled,
        min: minDate,
        max: maxDate,
        disabled: false,
        onValueChange: (next: Date | null) => controlledCalls.push(next),
      }),
    )
    expect(container.querySelector('[role="dialog"]')).toBeNull()

    // Same for readOnly toggling while open
    const dtTriggerAfter = container.querySelector(
      '[data-testid="controlled-dt"]',
    ) as HTMLButtonElement
    await click(dtTriggerAfter)
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()
    await renderNode(
      h(AndroidDateField, {
        type: 'datetime-local',
        'data-testid': 'controlled-dt',
        value: controlled,
        min: minDate,
        max: maxDate,
        readOnly: true,
        onValueChange: (next: Date | null) => controlledCalls.push(next),
      }),
    )
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    await renderNode(
      h(AndroidDateField, {
        type: 'datetime-local',
        'data-testid': 'controlled-dt',
        value: controlled,
        min: minDate,
        max: maxDate,
        readOnly: false,
        onValueChange: (next: Date | null) => controlledCalls.push(next),
      }),
    )
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(controlledCalls).toHaveLength(0)
  })
})
