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
      <video
        src={url}
        controls
        playsInline
        muted
        preload="metadata"
        aria-label={`App preview video ${fileName}`}
        className="block h-full w-full bg-black object-cover"
      />
    </div>
  )
}
