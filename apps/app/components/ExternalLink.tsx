import { One } from 'one'
import { useState, type ReactNode } from 'react'
import { feedback } from '../lib/feedback'

export function ExternalLink({
  href,
  children,
  className,
  label,
}: {
  href: string
  children: ReactNode
  className?: string
  label: string
}) {
  const [failed, setFailed] = useState(false)
  return (
    <>
      <button
        aria-label={label}
        className={className}
        onClick={() => {
          feedback('selection')
          setFailed(false)
          void One.Linking.open(href).catch(() => setFailed(true))
        }}
      >
        {children}
      </button>
      {failed && (
        <span className="caption" role="alert">
          Couldn’t open this link. Try again.
        </span>
      )}
    </>
  )
}
