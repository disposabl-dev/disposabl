// Appearance segmented toggle, ported from Exact's kit ModeToggle
// (packages/disposabl-kit/client/mode-toggle.contract): System/Light/Dark
// pill group. Reads/writes the appearance pref via lib/prefsStorage;
// global color-scheme forcing is deferred (Shell owns the scheme) — this
// slice only stores the preference.

import { useState } from 'react'
import type { Appearance } from '../../lib/prefs'
import { loadPrefs, pulse, savePrefs } from '../../lib/prefsStorage'
import { RADII, TOKENS } from '../../lib/tokens'

const OPTIONS: { value: Appearance; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

const trackStyle = {
  display: 'flex',
  flexDirection: 'row',
  alignItems: 'center',
  gap: 2,
  height: 36,
  paddingTop: 3,
  paddingBottom: 3,
  paddingLeft: 3,
  paddingRight: 3,
  boxSizing: 'border-box',
  borderRadius: RADII.pill,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surfaceSubtle,
  flexShrink: 0,
} satisfies One.CSSProperties

function optionStyle(selected: boolean): One.CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 28,
    paddingLeft: 10,
    paddingRight: 10,
    borderRadius: RADII.pill,
    border: selected ? `1px solid ${TOKENS.line}` : '1px solid transparent',
    backgroundColor: selected ? TOKENS.surface : 'transparent',
    boxShadow: selected ? '0 1px 2px light-dark(#101a321a, #0000004d)' : 'none',
    color: selected ? TOKENS.ink : TOKENS.muted,
    fontSize: 12.5,
    fontWeight: selected ? 650 : 550,
    cursor: 'pointer',
  }
}

export function ModeToggle() {
  const [appearance, setAppearance] = useState<Appearance>(() => loadPrefs().appearance)

  const choose = (value: Appearance) => {
    setAppearance(value)
    savePrefs({ ...loadPrefs(), appearance: value })
    pulse('selection')
  }

  return (
    <div
      role="group"
      aria-label="Appearance"
      style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 8 }}
    >
      <span style={{ color: TOKENS.muted, fontSize: 12, fontWeight: 550, paddingLeft: 8 }}>
        Appearance
      </span>
      <div style={trackStyle}>
        {OPTIONS.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={appearance === option.value}
            onClick={() => choose(option.value)}
            style={optionStyle(appearance === option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  )
}
