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

mock.module('one/ui', () => ({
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
const { Collapsible, CollapsibleContent, CollapsibleTrigger } =
  await import('../apps/app/components/ui/collapsible')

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
})
