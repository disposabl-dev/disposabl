import { expect, open, test } from 'one/test'
import { disconnectedConnections, requiredConnected } from '../lib/connections'
import { deriveStage, parseTopupInput } from '../lib/onboarding'

test('deriveStage follows the Exact onboarding stage matrix', async () => {
  // Panel override always wins.
  await expect(deriveStage('prompt', 'ready', true, 'local')).toBe('local')
  await expect(deriveStage('connections', 'subscribe', false, 'plans')).toBe('plans')
  await expect(deriveStage(null, null, false, 'return')).toBe('return')

  // Entry connections always shows connections.
  await expect(deriveStage('connections', 'unavailable', false)).toBe('connections')
  await expect(deriveStage('connections', 'ready', true)).toBe('connections')

  // Decision topup (subscribed, low credits) wins for any prompt-ish entry.
  await expect(deriveStage('prompt', 'topup', true)).toBe('topup')
  await expect(deriveStage(undefined, 'topup', true)).toBe('topup')
  await expect(deriveStage('plans', 'topup', true)).toBe('topup')

  // Topup entry with an active subscription -> topup stage.
  await expect(deriveStage('topup', 'subscribe', true)).toBe('topup')
  await expect(deriveStage('topup', 'ready', true)).toBe('topup')

  // Prompt entry + ready -> skip straight to connections.
  await expect(deriveStage('prompt', 'ready', true)).toBe('connections')

  // Return entry (One extension) -> return stage.
  await expect(deriveStage('return', 'ready', true)).toBe('return')
  await expect(deriveStage('return', 'unavailable', false)).toBe('return')

  // Everything else -> plans. A free user arriving via the topup entry
  // must subscribe first, matching Exact onboarding.contract:44.
  await expect(deriveStage('prompt', 'subscribe', false)).toBe('plans')
  await expect(deriveStage('prompt', 'unavailable', false)).toBe('plans')
  await expect(deriveStage('topup', 'subscribe', false)).toBe('plans')
  await expect(deriveStage('plans', 'ready', true)).toBe('plans')
  await expect(deriveStage(undefined, undefined, false)).toBe('plans')
})

test('parseTopupInput parses exact-cent dollar strings only', async () => {
  await expect(parseTopupInput('5')).toBe(500)
  await expect(parseTopupInput('5.50')).toBe(550)
  await expect(parseTopupInput('5.5')).toBe(550)
  await expect(parseTopupInput('12.75')).toBe(1275)
  await expect(parseTopupInput('4.99')).toBe(499)
  await expect(parseTopupInput(' 20 ')).toBe(2000)
  await expect(parseTopupInput('5.005')).toBe(null)
  await expect(parseTopupInput('abc')).toBe(null)
  await expect(parseTopupInput('')).toBe(null)
  await expect(parseTopupInput('   ')).toBe(null)
  await expect(parseTopupInput('-5')).toBe(null)
  await expect(parseTopupInput('5.')).toBe(null)
  await expect(parseTopupInput('$5')).toBe(null)
})

test('requiredConnected gates Continue on GitHub + Convex', async () => {
  await expect(requiredConnected(disconnectedConnections())).toBe(false)
  await expect(requiredConnected([])).toBe(false)

  const githubOnly = disconnectedConnections().map((c) =>
    c.provider === 'github' ? { ...c, connected: true } : c,
  )
  await expect(requiredConnected(githubOnly)).toBe(false)

  const githubConvex = githubOnly.map((c) =>
    c.provider === 'convex' ? { ...c, connected: true } : c,
  )
  await expect(requiredConnected(githubConvex)).toBe(true)

  // Apple/Play are optional either way.
  const all = githubConvex.map((c) => ({ ...c, connected: true }))
  await expect(requiredConnected(all)).toBe(true)
  const applePlayOnly = all.map((c) =>
    c.provider === 'github' || c.provider === 'convex' ? { ...c, connected: false } : c,
  )
  await expect(requiredConnected(applePlayOnly)).toBe(false)
})

test('billing return opens onboarding at the plans stage', async () => {
  const app = await open('/dashboard/billing')
  await expect(app.getByRole('heading')).toExist()
  await expect(app.getByRole('button', { name: 'Close' })).toExist()
  await expect(
    app.getByRole('radio', { name: 'Lite 500 monthly credits $5 per month' }),
  ).toExist()
  await expect(
    app.getByRole('radio', {
      name: 'Factory 10,000 monthly credits · Always-on agents $99 per month',
    }),
  ).toExist()
  await expect(app.getByTestId('onboarding-plan-lite')).toExist()
  await expect(app.getByTestId('onboarding-plan-factory')).toExist()
  // FREE_STATUS stub: billing off, so Pay is disabled.
  await expect(app.getByTestId('onboarding-pay')).toExist()
})
