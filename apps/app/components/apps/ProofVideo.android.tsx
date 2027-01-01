import { Android } from 'one/android'
import { useEffect, useState } from 'react'
import { hapticSelection, openExternalUrl } from '../../lib/native'
import { MaterialSurface } from '../design/MaterialSurface'
import { ActionBtn, IconBtn } from '../shared/SettingRow'

export function ProofVideo({ url, label }: { url: string; label?: string }) {
  const safeUrl = /^https?:\/\//i.test(url.trim()) ? url.trim() : null
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [safeUrl])
  if (!safeUrl) return null

  const openVideo = () => {
    hapticSelection()
    void openExternalUrl(safeUrl)
  }

  return (
    <MaterialSurface
      level="low"
      className="flex flex-col overflow-hidden rounded-[20px] border border-ds-border"
    >
      {failed ? (
        <div className="box-border flex h-[180px] w-full items-center justify-center bg-ds-surface-2 p-4">
          <ActionBtn variant="secondary" icon="play" onClick={openVideo}>
            Open video externally
          </ActionBtn>
        </div>
      ) : (
        <Android.VideoPlayer
          url={safeUrl}
          contentFit="contain"
          onVideoError={() => setFailed(true)}
          style={{ width: '100%', height: 210, backgroundColor: '#000000' }}
        />
      )}
      <div className="flex items-center justify-between gap-2 py-1.5 ps-3 pe-2">
        <span className="text-[12.5px] font-semibold text-ds-ink-secondary">
          {label ?? 'Verification video'}
        </span>
        <IconBtn
          icon="external"
          size={14.5}
          label="Open full video"
          className="sm:h-11 sm:w-11"
          onClick={openVideo}
        />
      </div>
    </MaterialSurface>
  )
}
