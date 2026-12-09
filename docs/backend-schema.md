# Backend schema (ground-up): connections

Built one piece at a time from first principles, taking proven
mechanics from `disposabl-dev/disposabl` where they earn it. Current
scope: `users`, provider `connections`, and resumable
`connectionFlows`. Apps/previews get their own ground-up redesign in
later steps and are not in the schema yet. No functions yet.

Target: `packages/backend/convex/schema.ts`.

## `connections` — one record per user

| Field | Meaning |
| --- | --- |
| `userId` | Owner. `by_userId` is the only index; app code treats it as unique per user. |
| `github?` | `{owner, installationId}` — a GitHub App installation. No secret stored; installation tokens are minted later from the app key. |
| `convex?` | `{teamId, sealedAccessToken}` — Convex OAuth access token, sealed (AES‑256‑GCM, AAD-bound to user/provider/team) at the functions step. |
| `apple?` | `{issuerId, sealedCredentials, macos?}` — App Store Connect API key plus generated distribution identity, sealed as one bundle. `macos` is the optional Developer ID signing identity (`sealedIdentity` + `expiresAt`): it belongs to the same issuer connection but is set up in a second stage and expires independently. |
| `play?` | `{clientEmail, sealedCredentials}` — Google Play service-account credentials, sealed. |

Connected = field present. Disconnect = clear the field. Status
labels derive from the stored public ids (`owner`, `teamId`,
`issuerId`, `clientEmail`); Apple's status additionally surfaces
`macos.expiresAt`. Secrets never leave server-side functions.

## `connectionFlows` — resumable handshakes

Flows are the pending half of connecting. A flow lets a user stop
midway — close the tab during OAuth, pause before pasting Apple/Play
credentials on the hosted setup page, defer choosing between GitHub
installations, or stop between Apple's credentials stage and its
macOS certificate stage — and finish later by returning with the
same state, until the flow expires.

Common fields for every provider: `userId` (binds the flow to its
starter), `provider`, `stateHash` (hash of the random state in the
link/callback; plaintext never stored), `expiresAt`, `consumed?`
(single-use marker checked at finish).

Provider extras, present only when that handshake needs them:

- `verifier?` — PKCE verifier (GitHub/Convex OAuth redirects).
- `githubCandidates?` — installations awaiting the user's choice.
- `appleStage?` — `"credentials"` | `"macos"` for Apple's two stages.
- `macosRequest?` — `{csr, sealedKey}` parked between generating the
  CSR and accepting the issued certificate.

Indexes: `by_stateHash` (callback/active lookups), `by_userId_and_provider`
(find or invalidate a user's pending flow, cleanup on disconnect),
`by_expiresAt` (sweep abandoned flows).

Lifecycle: start → flow pending → resume/finish anytime before
expiry → flow consumed, connection written. Starting a new flow for
the same user+provider supersedes the old one.

## Deliberately not yet

- `apps` / `previews` tables and the deployments that write them
  (next ground-up designs).
- Per-app store upload bookkeeping (source's `appleUploads` /
  `playUploads`) — belongs with apps/deployments, consuming the
  sealed credentials above.
- `CONNECTIONS_ENCRYPTION_KEY` env typing in `convex.config.ts` —
  arrives with the connections functions step that seals secrets.

All tables are new and empty; deploying is additive with no data
migration. This schema is not deployed yet.
