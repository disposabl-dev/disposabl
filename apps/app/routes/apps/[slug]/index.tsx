// App detail route (S7). Renders inside WorkspaceFrame (routes/apps/_layout).
//
// WIRING (when the Convex provider + backend land):
//   const data = useQuery(owner ? getOwnedAppPageRef : getAppPageRef, { slug })
//   sync preview metadata once on mount for owners:
//     useQuery(syncPreviewsRef, { slug })  // action via useMutation in Exact
//   status: data ? 'ready' : queryError ? 'failed' : 'loading'
//   callbacks: publishPreviewRef / discardPreviewRef / refreshPreviewRef
// Until then: local stub data below, callbacks pulse only.

import { useState } from 'react'
import { useParams } from 'one'
import { AppDetail } from '../../../components/appDetail/AppDetail'
import {
  AppDetailModal,
  type AppDetailModalMode,
} from '../../../components/appDetail/AppDetailModal'
import { pulse } from '../../../lib/prefsStorage'
import type { AppPageData, PlatformLink, PreviewItem } from '../../../lib/appDetail'

interface ModalState {
  open: boolean
  mode: AppDetailModalMode
  preview?: PreviewItem
  link?: PlatformLink
}

export default function AppDetailPage() {
  const { slug: slugParam } = useParams<{ slug: string }>()
  const slug = slugParam ?? 'app'
  const [modal, setModal] = useState<ModalState>({ open: false, mode: 'preview-review' })

  const data: AppPageData = {
    slug,
    name: slug,
    owner: true,
    releases: [],
    previews: [],
    previewTotal: 0,
  }

  const stub = () => pulse('selection')

  return (
    <>
      <AppDetail
        slug={slug}
        data={data}
        status="ready"
        onPublish={stub}
        onDiscard={stub}
        onRefresh={stub}
        onOpenPreview={(preview, mode) =>
          setModal({ open: true, mode: mode ?? 'preview-review', preview })
        }
        onOpenPlatform={(link) =>
          setModal({
            open: true,
            mode:
              link.platform === 'ios'
                ? 'ios'
                : link.platform === 'android' || link.platform === 'google-play'
                  ? 'android'
                  : 'preview-qr',
            link,
          })
        }
      />
      <AppDetailModal
        open={modal.open}
        onOpenChange={(open) => setModal((m) => ({ ...m, open }))}
        mode={modal.mode}
        preview={modal.preview}
        slug={slug}
        platformLink={modal.link}
        onPublish={stub}
        onDiscard={stub}
      />
    </>
  )
}
