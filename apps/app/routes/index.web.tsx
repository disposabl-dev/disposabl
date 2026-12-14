import { WebPage } from '@disposabl/kit/client/web'
import { api } from '../../../packages/backend/convex/_generated/api'
import Home from '../components/Home'

export default function Index() {
  return (
    <WebPage
      home={Home}
      mcp={api.platformKeys}
      getFile={api.files.getFile}
      feedback={api.feedback}
    />
  )
}
