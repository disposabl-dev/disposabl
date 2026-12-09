// Placeholder app data screen (S1 skeleton; S13 fills contents).

import { useParams } from 'one'
import { PlaceholderScreen } from '../../../components/PlaceholderScreen'

export default function AppData() {
  const { slug } = useParams<{ slug: string }>()
  return (
    <PlaceholderScreen
      title="App data"
      body={`Data for ${slug} will be available here.`}
    />
  )
}
