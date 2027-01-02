import { Component, type ErrorInfo, type ReactNode } from 'react'

/**
 * Peach's hosted Wasm simulator (`?host=peach`) exposes `__peach_kit_modules` /
 * `__onePeachHostModules` and does not implement the native `webView` host operation
 * (calling `__peachCall("webView", ...)` inside One's deferred `requestAnimationFrame`
 * throws asynchronously outside React's error boundary). Real Apple and Android native
 * binaries never define these globals.
 */
export function isPeachHostedRuntime(): boolean {
  const g = globalThis as { __peach_kit_modules?: unknown; __onePeachHostModules?: unknown }
  return Boolean(g.__peach_kit_modules || g.__onePeachHostModules)
}

export type NativeWebViewBoundaryProps = {
  resetKey?: string | number
  fallback: ReactNode | ((error: Error, reset: () => void) => ReactNode)
  onError?: (error: Error, info: ErrorInfo) => void
  children: ReactNode
}

type NativeWebViewBoundaryState = {
  error: Error | null
}

export class NativeWebViewBoundary extends Component<
  NativeWebViewBoundaryProps,
  NativeWebViewBoundaryState
> {
  state: NativeWebViewBoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): NativeWebViewBoundaryState {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    this.props.onError?.(error, info)
  }

  componentDidUpdate(prevProps: NativeWebViewBoundaryProps) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null })
    }
  }

  private readonly reset = () => {
    this.setState({ error: null })
  }

  render() {
    if (this.state.error) {
      const { fallback } = this.props
      return typeof fallback === 'function' ? fallback(this.state.error, this.reset) : fallback
    }
    return this.props.children
  }
}
