/**
 * Android fallback for MessageMarkdown.
 *
 * One's native support package ships one/markdown entries for
 * browser, iOS, macOS and Linux, but no Android one (still true in 3.2.5)
 * (node_modules/@one/native-compiler/.../src/markdown/index.android.ts
 * is absent upstream), so importing 'one/markdown' anywhere in the
 * tree makes Android OTA/native bundling fail with ENOENT. Until
 * upstream adds the Android entry, Android assistant replies render
 * as plain pre-wrapped text: content preserved, formatting dropped.
 * Remove this file (and its comment) once One ships the Android
 * markdown entry — MessageMarkdown.tsx then covers every platform.
 */
export function MessageMarkdown({
  source,
}: {
  source: string
  streaming?: boolean
}) {
  return <span style={{ whiteSpace: 'pre-wrap' }}>{source}</span>
}
