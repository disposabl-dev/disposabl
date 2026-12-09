// Settings screen (S11): full-page Settings component. Modal/sheet
// presentation (Exact presents settings as a modal sheet) is deferred to
// the settings/auth-gating slice.
//
// WIRING: pass signedIn/accountName/accountEmail from the Convex auth
// session once auth lands; the component defaults to the signed-out stub.

import { Settings } from '../components/settings/Settings'

export default function SettingsRoute() {
  return <Settings />
}
