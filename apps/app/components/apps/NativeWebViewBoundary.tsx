import { Component, type ErrorInfo, type ReactNode } from 'react'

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
