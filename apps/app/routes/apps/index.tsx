// Apps library route (S5). Renders inside WorkspaceFrame
// (routes/apps/_layout.tsx).
//
// Backend wiring (one line when the Convex provider exists):
//   const rows = useQuery(listAppsRef, { paginationOpts: { cursor: null, numItems: 100 } })
//   <AppsList apps={dedupeApps(rows?.page ?? [])}
//             drafts={useQuery(listDraftThreadsRef, {}) ?? []}
//             status={rows ? 'ready' : 'loading'} ... />
// Until then: local stub state (empty, ready) — no useQuery calls.

import { useRouter } from 'one'
import { AppsList } from '../../components/apps/AppsList'

export default function AppsIndex() {
  const router = useRouter()
  return (
    <AppsList
      apps={[]}
      drafts={[]}
      status="ready"
      onOpenApp={(slug) => void router.push(`/apps/${slug}`)}
      onOpenDraft={(id) => void router.push(`/chat/${id}`)}
      onCreateApp={() => void router.push('/chat')}
    />
  )
}
