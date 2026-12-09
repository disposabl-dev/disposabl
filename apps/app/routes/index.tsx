// Native welcome screen (S3). Web keeps the S2 landing page, which now
// lives verbatim in routes/index.web.tsx; this shared file is picked for
// every native target. See components/welcome/WelcomeScreen.tsx.

import { WelcomeScreen } from '../components/welcome/WelcomeScreen'

export default function Index() {
  return <WelcomeScreen />
}
