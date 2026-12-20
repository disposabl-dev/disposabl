import type { ReactNode } from 'react'

export function Callout({
  type = 'note',
  title,
  children,
}: {
  type?: 'note' | 'tip' | 'info' | 'warning' | 'danger'
  title?: string
  children?: ReactNode
}) {
  const kind = ['note', 'tip', 'info', 'warning', 'danger'].includes(type) ? type : 'note'
  const label =
    title ||
    (kind === 'tip'
      ? 'Tip'
      : kind === 'warning'
        ? 'Warning'
        : kind === 'danger'
          ? 'Caution'
          : kind === 'info'
            ? 'Info'
            : 'Note')
  return (
    <aside className={`docs-callout docs-callout-${kind}`} role="note">
      <div className="docs-callout-title">{label}</div>
      <div className="docs-callout-body">{children}</div>
    </aside>
  )
}

export function Cards({ children }: { children?: ReactNode }) {
  return <div className="docs-cards">{children}</div>
}

export function Card({
  title,
  description,
  href,
  children,
}: {
  title: string
  description?: string
  href?: string
  children?: ReactNode
}) {
  const inner = (
    <>
      <div className="docs-card-head">
        <span className="docs-card-title">{title}</span>
        {href ? (
          <svg
            width={15}
            height={15}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.85}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            className="docs-card-arrow"
          >
            <path d="M5 12h14" />
            <path d="m13 6 6 6-6 6" />
          </svg>
        ) : null}
      </div>
      {description ? <p className="docs-card-desc">{description}</p> : null}
      {children ? <div className="docs-card-body">{children}</div> : null}
    </>
  )
  if (href) {
    return (
      <a className="docs-card docs-card-link" href={href}>
        {inner}
      </a>
    )
  }
  return <div className="docs-card">{inner}</div>
}

export function Steps({ children }: { children?: ReactNode }) {
  return <div className="docs-steps">{children}</div>
}

export function Step({ title, children }: { title?: string; children?: ReactNode }) {
  return (
    <div className="docs-step">
      {title ? <div className="docs-step-title">{title}</div> : null}
      <div className="docs-step-body">{children}</div>
    </div>
  )
}

export function Badge({ children }: { children?: ReactNode }) {
  return <span className="docs-inline-badge">{children}</span>
}

export const docsMarkdownComponents = {
  Callout,
  Notice: Callout,
  Cards,
  Card,
  Steps,
  Step,
  Badge,
}
