import { openExternalUrl } from '../../lib/native'
import { Glyph } from '../design/Icons'

export function PreviewVideoTile({
  url,
  fileName,
  className,
}: {
  url: string
  fileName: string
  className?: string
}) {
  return (
    <div className={className}>
      <button
        type="button"
        onClick={() => void openExternalUrl(url)}
        aria-label={`Open preview video ${fileName}`}
        className="flex h-full w-full cursor-pointer flex-col items-center justify-center gap-2 border-0 bg-ds-surface-2 px-3 text-center text-xs font-medium text-ds-ink"
      >
        <Glyph name="play" size={22} />
        <span className="max-w-full truncate">{fileName}</span>
      </button>
    </div>
  )
}
