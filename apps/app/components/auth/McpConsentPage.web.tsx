import { McpConsentPage as KitMcpConsentPage } from '@disposabl/kit/client/auth/ui/McpConsentPage'
import type { McpConsentApi } from '@disposabl/kit/client/mcp-consent'
import { app } from '../../lib/features'
import { DisposablMark } from '../design/Brand'

export function McpConsentPage({ api }: { api: McpConsentApi }) {
  return (
    <div data-ph-block="" data-ph-mask="" className="ds-desktop-surface">
      <KitMcpConsentPage api={api} appName={app.name} logo={<DisposablMark size={38} />} />
    </div>
  )
}
