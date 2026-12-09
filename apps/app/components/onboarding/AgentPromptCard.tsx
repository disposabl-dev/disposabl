// Agent prompt card, ported from Exact's AgentPromptCard
// (apps/apps/agent-prompt.contract). Copy is hardcoded English from
// apps/apps/strings/en.json (agentPrompt.*); localization skipped per
// port plan. Variants mirror Exact: card = copy button full-width below
// the prompt text; full = copy button in the header row + harness line;
// footer = full's compact pill-button treatment.

import { useState } from 'react'
import { One } from 'one'
import { pulse } from '../../lib/prefsStorage'
import { TOKENS } from '../../lib/tokens'

const AGENT_PROMPT_TEXT =
  'Help me understand what Disposabl (bunx create-disposabl-app@latest) offers and ask me what I want to build.'
const AGENT_PROMPT_LABEL = 'Prompt your agent'
const AGENT_PROMPT_COPY = 'Copy prompt'
const AGENT_PROMPT_COPIED = 'Copied'
const AGENT_PROMPT_HARNESSES =
  'Works with Claude Code, Codex, Antigravity, Cursor & any coding agent.'

export function AgentPromptCard({ variant }: { variant: 'card' | 'full' | 'footer' }) {
  const [copied, setCopied] = useState(false)
  const isCard = variant === 'card'
  const isFull = variant === 'full'

  const copy = async () => {
    try {
      await One.Clipboard.setString(AGENT_PROMPT_TEXT)
    } catch {
      // Clipboard unavailable — button still flashes the copied state,
      // matching Pricing's AgentPromptCopyButton stub behavior.
    }
    setCopied(true)
    pulse('success')
    setTimeout(() => setCopied(false), 2000)
  }

  const copyButton = (
    <button
      type="button"
      onClick={() => void copy()}
      data-testid="agent-prompt-copy"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: isCard ? 6 : 5,
        width: isCard ? '100%' : 'auto',
        minHeight: isCard ? 38 : 30,
        boxSizing: 'border-box',
        paddingLeft: isCard ? 14 : 11,
        paddingRight: isCard ? 14 : 11,
        borderRadius: isCard ? 10 : 999,
        border: `1px solid ${copied ? TOKENS.publish : isCard || variant === 'footer' ? TOKENS.line : TOKENS.ink}`,
        backgroundColor: copied ? TOKENS.surfaceSubtle : isCard || variant === 'footer' ? TOKENS.surface : TOKENS.ink,
        color: copied ? TOKENS.publish : isCard || variant === 'footer' ? TOKENS.ink : TOKENS.paper,
        fontSize: isCard ? 13 : 12,
        fontWeight: 600,
        cursor: 'pointer',
        flexShrink: 0,
        whiteSpace: 'nowrap',
      } satisfies One.CSSProperties}
    >
      <svg
        width={isCard ? 14 : 13}
        height={isCard ? 14 : 13}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2.1}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        {copied ? (
          <path d="M20 6 9 17l-5-5" />
        ) : (
          <>
            <rect x={9} y={9} width={13} height={13} rx={2} />
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
          </>
        )}
      </svg>
      {copied ? AGENT_PROMPT_COPIED : AGENT_PROMPT_COPY}
    </button>
  )

  return (
    <div
      data-testid="agent-prompt-card"
      style={{
        width: '100%',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        gap: isFull ? 12 : 10,
        padding: isFull ? '16px 18px' : '12px 14px',
        borderRadius: isFull ? 16 : 14,
        border: `1px solid ${TOKENS.line}`,
        backgroundColor: TOKENS.surfaceSubtle,
      } satisfies One.CSSProperties}
    >
      <div
        style={{
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          width: '100%',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <svg
            width={14}
            height={14}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            style={{ flexShrink: 0, color: TOKENS.coral }}
          >
            <path d="M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2L12 3z" />
          </svg>
          <span style={{ fontSize: 12, fontWeight: 650, color: TOKENS.ink, whiteSpace: 'nowrap' }}>
            {AGENT_PROMPT_LABEL}
          </span>
        </div>
        {!isCard ? copyButton : null}
      </div>
      <p
        data-testid="agent-prompt-text"
        style={{
          margin: 0,
          fontSize: isFull ? 14 : 12.5,
          lineHeight: 1.5,
          color: TOKENS.ink,
          whiteSpace: 'normal',
        }}
      >
        {AGENT_PROMPT_TEXT}
      </p>
      {isCard ? (
        copyButton
      ) : (
        <p style={{ margin: 0, fontSize: 11.5, color: TOKENS.muted, whiteSpace: 'normal' }}>
          {AGENT_PROMPT_HARNESSES}
        </p>
      )}
    </div>
  )
}
