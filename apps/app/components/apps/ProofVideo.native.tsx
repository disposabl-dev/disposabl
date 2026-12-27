import { Android } from 'one/android'
import { iOS } from 'one/ios'
import { useEffect, useState } from 'react'
import { hapticSelection, openExternalUrl } from '../../lib/native'
import { Glyph } from '../design/Icons'
import { MaterialSurface } from '../design/MaterialSurface'

export function ProofVideo({ url, label }: { url: string; label?: string }) {
  const safeUrl = /^https?:\/\//i.test(url.trim()) ? url.trim() : null
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setFailed(false)
  }, [safeUrl])

  if (!safeUrl) return null

  const openVideo = () => {
    hapticSelection()
    void openExternalUrl(safeUrl)
  }

  const isIos = process.env.ONE_PLATFORM === 'ios'
  const isAndroid = process.env.ONE_PLATFORM === 'android'

  if (!isIos && !isAndroid) {
    return (
      <button
        type="button"
        onClick={openVideo}
        className="flex cursor-pointer items-center justify-between gap-2.5 rounded-xl border border-ds-border bg-ds-surface-2 px-3.5 py-2.5 text-[13px] font-semibold text-ds-ink hover:bg-ds-hover active:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus"
      >
        <span>{label ?? 'Verification video'}</span>
        <span className="text-xs text-ds-emerald">Play</span>
      </button>
    )
  }

  const body = (
    <>
      {failed ? (
        <div className="flex h-[180px] w-full items-center justify-center bg-ds-surface-2 p-4 box-border">
          <button
            type="button"
            onClick={openVideo}
            className="inline-flex min-h-11 sm:min-h-9 cursor-pointer items-center justify-center gap-2 rounded-lg border border-ds-border bg-ds-surface-2 px-3 text-[13px] font-medium text-ds-ink hover:bg-ds-surface-3 active:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus"
          >
            <Glyph name="play" size={14} />
            <span>Open video externally</span>
          </button>
        </div>
      ) : isIos ? (
        <iOS.VideoPlayer
          url={safeUrl}
          contentFit="contain"
          onVideoError={() => setFailed(true)}
          style={{ width: '100%', height: 210, backgroundColor: '#000000' }}
        />
      ) : (
        <Android.VideoPlayer
          url={safeUrl}
          contentFit="contain"
          onVideoError={() => setFailed(true)}
          style={{ width: '100%', height: 210, backgroundColor: '#000000' }}
        />
      )}
      <div className="flex items-center justify-between gap-2 py-1.5 pe-2 ps-3">
        <span className="text-[12.5px] font-semibold text-ds-ink-secondary">
          {label ?? 'Verification video'}
        </span>
        <button
          type="button"
          aria-label="Open full video"
          onClick={openVideo}
          className="inline-flex h-11 w-11 min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-lg border-0 bg-transparent text-ds-ink-secondary hover:bg-ds-hover hover:text-ds-ink active:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus"
        >
          <Glyph name="external" size={14.5} />
        </button>
      </div>
    </>
  )

  return isAndroid ? (
    <MaterialSurface
      level="low"
      className="flex flex-col overflow-hidden rounded-[20px] border border-ds-border"
    >
      {body}
    </MaterialSurface>
  ) : (
    <div className="flex flex-col overflow-hidden rounded-2xl border border-ds-border bg-ds-surface">
      {body}
    </div>
  )
}
