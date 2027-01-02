import { afterEach, describe, expect, mock, test } from 'bun:test'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { Window } from 'happy-dom'

const appRequire = createRequire(resolve(import.meta.dir, '../apps/app/package.json'))
const React = appRequire('react') as typeof import('../apps/app/node_modules/react')
const { act, createElement } = React
const { createRoot } = appRequire(
  'react-dom/client',
) as typeof import('../apps/app/node_modules/react-dom/client')

let webViewBehavior: 'throw' | 'render' = 'throw'
let webViewRenderCount = 0
let lastWebViewProps: Record<string, unknown> | null = null
const openedExternalUrls: string[] = []

mock.module('one', () => ({
  One: {
    Haptics: {
      selection: () => {},
      impact: () => {},
      notification: () => {},
    },
    Linking: {
      open: async (url: string) => {
        openedExternalUrls.push(url)
        return true
      },
    },
    Clipboard: { setString: async () => true },
    Storage: { getItem: () => null, setItem: () => {} },
    DocumentPicker: { getDocument: async () => null },
  },
  platform: 'ios',
  useUserScheme: () => ({ setting: 'system', value: 'light', set: () => {} }),
}))

const stubGroup = () =>
  new Proxy(() => null, {
    get: () => () => null,
  })

mock.module('one/ui', () => ({
  AlertDialog: stubGroup(),
  Avatar: stubGroup(),
  Collapsible: stubGroup(),
  Dialog: stubGroup(),
  Field: stubGroup(),
  Fieldset: stubGroup(),
  Form: stubGroup(),
  Menu: stubGroup(),
  Sheet: stubGroup(),
  Switch: stubGroup(),
  TextArea: stubGroup(),
  Toggle: stubGroup(),
  ToggleGroup: stubGroup(),
  Tooltip: stubGroup(),
  Button: ({
    children,
    onClick,
    className,
    disabled,
    ...rest
  }: Record<string, unknown>) =>
    createElement(
      'button',
      {
        type: 'button',
        className: typeof className === 'string' ? className : undefined,
        disabled: Boolean(disabled),
        onClick: onClick as (() => void) | undefined,
        'aria-label': rest['aria-label'],
        'aria-pressed': rest['aria-pressed'],
      },
      children as React.ReactNode,
    ),
  Input: (props: Record<string, unknown>) => createElement('input', props),
  Spinner: () => createElement('span', { 'data-testid': 'spinner' }),
  WebView: (props: { source: string; [key: string]: unknown }) => {
    webViewRenderCount += 1
    lastWebViewProps = props
    if (webViewBehavior === 'throw') {
      throw new Error('core operation webView requires a Peach host adapter')
    }
    return createElement('div', { 'data-testid': 'mock-webview', 'data-source': props.source })
  },
}))

const { isPeachHostedRuntime, NativeWebViewBoundary } = await import(
  '../apps/app/components/apps/NativeWebViewBoundary'
)
const { SandboxCanvasFrame } = await import(
  '../apps/app/components/apps/SandboxCanvasFrame.native'
)
const { LivePreview } = await import('../apps/app/components/apps/LivePreview.native')

type MountedDom = {
  container: HTMLElement
  unmount: () => Promise<void>
  rerender: (node: React.ReactNode) => Promise<void>
}

const activeCleanups: Array<() => Promise<void>> = []

async function mountInDom(initialNode: React.ReactNode): Promise<MountedDom> {
  const win = new Window({ url: 'http://localhost/' })
  const prevWindow = (globalThis as Record<string, unknown>).window
  const prevDocument = (globalThis as Record<string, unknown>).document
  const prevHTMLElement = (globalThis as Record<string, unknown>).HTMLElement
  const prevActEnv = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT
  ;(globalThis as Record<string, unknown>).window = win
  ;(globalThis as Record<string, unknown>).document = win.document
  ;(globalThis as Record<string, unknown>).HTMLElement = win.HTMLElement
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

  const container = win.document.createElement('div')
  win.document.body.appendChild(container)
  const root = createRoot(container as unknown as Element)

  const prevConsoleError = console.error
  console.error = (...args: unknown[]) => {
    const joined = args.map((a) => String(a)).join(' ')
    if (
      joined.includes('The above error occurred') ||
      joined.includes('core operation webView requires a Peach host adapter')
    ) {
      return
    }
    prevConsoleError(...args)
  }

  await act(async () => {
    root.render(initialNode)
  })

  let cleaned = false
  const unmount = async () => {
    if (cleaned) return
    cleaned = true
    await act(async () => {
      root.unmount()
    })
    console.error = prevConsoleError
    if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window
    else (globalThis as Record<string, unknown>).window = prevWindow
    if (prevDocument === undefined) delete (globalThis as Record<string, unknown>).document
    else (globalThis as Record<string, unknown>).document = prevDocument
    if (prevHTMLElement === undefined) delete (globalThis as Record<string, unknown>).HTMLElement
    else (globalThis as Record<string, unknown>).HTMLElement = prevHTMLElement
    if (prevActEnv === undefined) {
      delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT
    } else {
      ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevActEnv
    }
    await win.happyDOM.close()
  }
  activeCleanups.push(unmount)

  return {
    container: container as unknown as HTMLElement,
    unmount,
    rerender: async (node: React.ReactNode) => {
      await act(async () => {
        root.render(node)
      })
    },
  }
}

afterEach(async () => {
  webViewBehavior = 'throw'
  webViewRenderCount = 0
  lastWebViewProps = null
  openedExternalUrls.length = 0
  delete (globalThis as Record<string, unknown>).__peach_kit_modules
  delete (globalThis as Record<string, unknown>).__onePeachHostModules
  while (activeCleanups.length > 0) {
    await activeCleanups.pop()!()
  }
})

describe('Native WebView ErrorBoundary fallback (Peach / iPhone Duo laptop posture)', () => {
  test('NativeWebViewBoundary catches render errors, invokes onError, and resets on resetKey change or reset()', async () => {
    let shouldThrow = true
    const caughtMessages: string[] = []

    function FlakyChild() {
      if (shouldThrow) throw new Error('core operation webView requires a Peach host adapter')
      return createElement('div', { 'data-testid': 'recovered' }, 'WebView Ready')
    }

    const dom = await mountInDom(
      createElement(
        NativeWebViewBoundary,
        {
          resetKey: 'k1',
          onError: (err) => caughtMessages.push(err.message),
          fallback: (err, reset) =>
            createElement(
              'div',
              { 'data-testid': 'fallback' },
              createElement('span', null, err.message),
              createElement('button', { type: 'button', onClick: reset }, 'Reset'),
            ),
        },
        createElement(FlakyChild),
      ),
    )

    expect(caughtMessages).toEqual(['core operation webView requires a Peach host adapter'])
    expect(dom.container.textContent).toContain('core operation webView requires a Peach host adapter')

    // Changing resetKey resets the boundary and re-renders children cleanly
    shouldThrow = false
    await dom.rerender(
      createElement(
        NativeWebViewBoundary,
        {
          resetKey: 'k2',
          onError: (err) => caughtMessages.push(err.message),
          fallback: createElement('div', null, 'Fallback'),
        },
        createElement(FlakyChild),
      ),
    )
    expect(dom.container.textContent).toContain('WebView Ready')
  })

  test('SandboxCanvasFrame.native catches Peach WebView adapter throw, hides stuck loader, opens external browser, and retries cleanly', async () => {
    webViewBehavior = 'throw'
    let retryCalls = 0
    const canvasUrl = 'https://canvas.example.disposabl.dev/session/abc'

    const dom = await mountInDom(
      createElement(
        'div',
        { 'data-testid': 'parent-workspace' },
        createElement('span', null, 'Workspace Alive'),
        createElement(SandboxCanvasFrame, {
          url: canvasUrl,
          appId: 'app_1',
          boardReady: true,
          boardStarting: false,
          reloadKey: 0,
          onRetry: () => {
            retryCalls += 1
          },
        }),
      ),
    )

    // Parent workspace did NOT crash into WorkspaceErrorBoundary
    expect(dom.container.textContent).toContain('Workspace Alive')
    expect(dom.container.textContent).toContain('Embedded Canvas unavailable')
    expect(dom.container.textContent).not.toContain('Loading Canvas')

    const buttons = Array.from(dom.container.querySelectorAll('button'))
    const openBtn = buttons.find((b) => b.textContent?.includes('Open Canvas in browser'))
    const retryBtn = buttons.find((b) => b.textContent?.trim() === 'Retry')
    expect(openBtn).toBeTruthy()
    expect(retryBtn).toBeTruthy()

    await act(async () => {
      openBtn!.click()
    })
    expect(openedExternalUrls).toEqual([canvasUrl])

    // Retrying after WebView adapter becomes available recovers the embedded WebView
    webViewBehavior = 'render'
    await act(async () => {
      retryBtn!.click()
    })
    expect(retryCalls).toBe(1)
    const mountedWebView = dom.container.querySelector('[data-testid="mock-webview"]')
    expect(mountedWebView).toBeTruthy()
    expect(mountedWebView?.getAttribute('data-source')).toBe(canvasUrl)
  })

  test('SandboxCanvasFrame.native transitioning from standby to ready hides Loading Canvas when WebView throws', async () => {
    webViewBehavior = 'throw'
    const canvasUrl = 'https://canvas.example.disposabl.dev/session/standby-transition'

    const dom = await mountInDom(
      createElement(SandboxCanvasFrame, {
        url: null,
        appId: 'app_1',
        boardReady: false,
        boardStarting: true,
        reloadKey: 0,
      }),
    )
    expect(dom.container.textContent).toContain('Starting Disposabl Canvas')

    await dom.rerender(
      createElement(SandboxCanvasFrame, {
        url: canvasUrl,
        appId: 'app_1',
        boardReady: true,
        boardStarting: false,
        reloadKey: 0,
      }),
    )

    expect(dom.container.textContent).toContain('Embedded Canvas unavailable')
    expect(dom.container.textContent).not.toContain('Loading Canvas')
  })

  test('LivePreview.native catches Peach WebView adapter throw and renders explicit unavailable state (never sample DemoAppCanvas) with open-in-browser and retry', async () => {
    webViewBehavior = 'throw'
    let reloadCalls = 0
    const app = {
      _id: 'app_123',
      name: 'Snowglobe Studio',
      slug: 'snowglobe-studio',
      access: 'owner' as const,
      deployments: [],
    }
    const liveUrl = 'https://snowglobe.disposabl.dev'

    const dom = await mountInDom(
      createElement(
        'div',
        { 'data-testid': 'parent-workspace' },
        createElement('span', null, 'Workspace Alive'),
        createElement(LivePreview, {
          app: app as Parameters<typeof LivePreview>[0]['app'],
          url: liveUrl,
          reloadKey: 0,
          onReload: () => {
            reloadCalls += 1
          },
        }),
      ),
    )

    // Parent workspace stays alive, URL host stays visible, explicit unavailable state shown (no sample DemoAppCanvas)
    expect(dom.container.textContent).toContain('Workspace Alive')
    expect(dom.container.textContent).toContain('snowglobe.disposabl.dev')
    expect(dom.container.textContent).toContain('Embedded preview unavailable')
    expect(dom.container.textContent).not.toContain('Glass dome refraction')
    expect(webViewRenderCount).toBeGreaterThanOrEqual(1)

    const buttons = Array.from(dom.container.querySelectorAll('button'))
    const openBtn = buttons.find((b) => b.textContent?.includes('Open in'))
    const retryBtn = buttons.find((b) => b.textContent?.trim() === 'Retry')
    expect(openBtn).toBeTruthy()
    expect(retryBtn).toBeTruthy()

    await act(async () => {
      openBtn!.click()
    })
    expect(openedExternalUrls).toEqual([`${liveUrl}/`])

    // Clicking Retry after WebView adapter becomes available recovers the embedded WebView
    webViewBehavior = 'render'
    await act(async () => {
      retryBtn!.click()
    })
    expect(reloadCalls).toBe(1)
    const mountedWebView = dom.container.querySelector('[data-testid="mock-webview"]')
    expect(mountedWebView).toBeTruthy()
    expect(mountedWebView?.getAttribute('data-source')).toBe(`${liveUrl}/`)
  })

  test('Peach hosted simulator (__peach_kit_modules or __onePeachHostModules) skips mounting WebView completely to prevent uncaught rAF host-adapter throws on Duo', async () => {
    expect(isPeachHostedRuntime()).toBe(false)
    ;(globalThis as Record<string, unknown>).__onePeachHostModules = {}
    expect(isPeachHostedRuntime()).toBe(true)
    delete (globalThis as Record<string, unknown>).__onePeachHostModules
    expect(isPeachHostedRuntime()).toBe(false)
    ;(globalThis as Record<string, unknown>).__peach_kit_modules = {}
    expect(isPeachHostedRuntime()).toBe(true)

    webViewBehavior = 'render'
    const app = {
      _id: 'app_duo',
      name: 'SnowGlobe 3D',
      slug: 'snowglobe-3d',
      access: 'owner' as const,
      deployments: [],
    }
    const dom = await mountInDom(
      createElement(
        'div',
        null,
        createElement(LivePreview, {
          app: app as Parameters<typeof LivePreview>[0]['app'],
          url: 'https://snowglobe.disposabl.dev',
          reloadKey: 0,
        }),
        createElement(SandboxCanvasFrame, {
          url: 'https://canvas.example.disposabl.dev/session/duo',
          appId: 'app_duo',
          boardReady: true,
          boardStarting: false,
          reloadKey: 0,
        }),
      ),
    )

    expect(webViewRenderCount).toBe(0)
    expect(dom.container.textContent).toContain('Embedded preview unavailable')
    expect(dom.container.textContent).toContain('Embedded Canvas unavailable')
    expect(dom.container.textContent).not.toContain('Loading Canvas')
  })

  test('SandboxCanvasFrame.native handles pre-load -999 cancels, boardReady/reloadKey resets, and WKWebView SPA history.replaceState onLoadStart cleanly', async () => {
    webViewBehavior = 'render'
    const canvasUrl = 'http://127.0.0.1:9138/'
    const dom = await mountInDom(
      createElement(SandboxCanvasFrame, {
        url: canvasUrl,
        appId: 'Disposabl',
        boardReady: true,
        boardStarting: false,
        reloadKey: 0,
      }),
    )

    expect(dom.container.textContent).toContain('Loading Canvas')

    // Pre-load -999 cancel followed synchronously by onLoadEnd (matching One's dispatchWebViewEvent)
    // must NOT mark hasLoadedRef or suppress a subsequent real connection failure.
    await act(async () => {
      ;(lastWebViewProps?.onError as ((desc?: string) => void) | undefined)?.(
        'The operation couldn’t be completed. (NSURLErrorDomain error -999.)',
      )
      ;(lastWebViewProps?.onLoadEnd as (() => void) | undefined)?.()
    })
    expect(dom.container.textContent).not.toContain('Could not load Disposabl Canvas')

    // Real error containing a `-999` URL slug must NOT be misclassified as a cancel.
    await act(async () => {
      ;(lastWebViewProps?.onError as ((desc?: string) => void) | undefined)?.(
        'Could not connect to https://sandbox-999.disposabl.dev',
      )
      ;(lastWebViewProps?.onLoadEnd as (() => void) | undefined)?.()
    })
    expect(dom.container.textContent).toContain('Could not load Disposabl Canvas')

    // reloadKey increment clears failure, resets hasLoadedRef, and recovers on genuine onLoadEnd.
    await dom.rerender(
      createElement(SandboxCanvasFrame, {
        url: canvasUrl,
        appId: 'Disposabl',
        boardReady: true,
        boardStarting: false,
        reloadKey: 1,
      }),
    )
    expect(dom.container.textContent).not.toContain('Could not load Disposabl Canvas')
    expect(dom.container.textContent).toContain('Loading Canvas')
    await act(async () => {
      ;(lastWebViewProps?.onLoadEnd as (() => void) | undefined)?.()
    })
    expect(dom.container.textContent).not.toContain('Loading Canvas')

    // Simulated WKWebView SPA history.replaceState firing onLoadStart without a matching onLoadEnd
    await act(async () => {
      ;(lastWebViewProps?.onLoadStart as (() => void) | undefined)?.()
    })
    expect(dom.container.textContent).not.toContain('Loading Canvas')

    // Confirmed -999 cancel after load does not replace working Canvas with error screen
    await act(async () => {
      ;(lastWebViewProps?.onError as ((desc?: string) => void) | undefined)?.(
        'The operation couldn’t be completed. (NSURLErrorDomain error -999.)',
      )
      ;(lastWebViewProps?.onLoadEnd as (() => void) | undefined)?.()
    })
    expect(dom.container.textContent).not.toContain('Could not load Disposabl Canvas')

    // Real navigation failure after initial load still surfaces the Retry error screen
    await act(async () => {
      ;(lastWebViewProps?.onError as ((desc?: string) => void) | undefined)?.('Server unreachable')
      ;(lastWebViewProps?.onLoadEnd as (() => void) | undefined)?.()
    })
    expect(dom.container.textContent).toContain('Could not load Disposabl Canvas')

    // boardReady toggling true -> false -> true clears error and resets hasLoadedRef so new mount shows Loading Canvas
    // and surfaces real failures again instead of staying silently blank.
    await dom.rerender(
      createElement(SandboxCanvasFrame, {
        url: canvasUrl,
        appId: 'Disposabl',
        boardReady: false,
        boardStarting: true,
        reloadKey: 1,
      }),
    )
    expect(dom.container.textContent).toContain('Starting Disposabl Canvas')

    await dom.rerender(
      createElement(SandboxCanvasFrame, {
        url: canvasUrl,
        appId: 'Disposabl',
        boardReady: true,
        boardStarting: false,
        reloadKey: 1,
      }),
    )
    expect(dom.container.textContent).toContain('Loading Canvas')
    await act(async () => {
      ;(lastWebViewProps?.onError as ((desc?: string) => void) | undefined)?.('Connection refused')
      ;(lastWebViewProps?.onLoadEnd as (() => void) | undefined)?.()
    })
    expect(dom.container.textContent).toContain('Could not load Disposabl Canvas')
  })
})
