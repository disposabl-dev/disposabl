// MCP consent route (S12). Stub status derivation mirrors Exact's guard
// (app.contract:1421-1422): a missing ?request or ?error=1 is expired.
//
// WIRING: when the backend consent loader exists, load the request by id
// (GET /api/mcp/consent?request=…), pass clientName/scopes/compareCode/
// destination with status 'ready', and submit the decision from
// onDecide (top-level form POST on web — see platform-web.js in Exact).
// Until then a present request renders the failed state rather than a
// forever-spinner.

import { useSearchParams } from 'one'
import { ConsentForm } from '../components/consent/ConsentForm'

export default function Consent() {
  const searchParams = useSearchParams()
  const request = searchParams.get('request')
  const error = searchParams.get('error')
  const status = !request || error === '1' ? 'expired' : 'failed'

  return <ConsentForm status={status} />
}
