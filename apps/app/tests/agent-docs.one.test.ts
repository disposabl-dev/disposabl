import { expect, open, test } from 'one/test'

test(
  'docs landing and agent guides link cleanly to kit pages and back to the index',
  async () => {
    const landing = await open('/docs')
    await expect(landing.getByTestId('docs-heading')).toHaveText('Disposabl Documentation')
    await landing.getByRole('link', { name: 'Payments & paywalls' }).tap()
    await expect(landing.getByTestId('docs-heading')).toHaveText('Payments & Paywall Guide')

    const workflowLanding = await open('/docs')
    await workflowLanding.getByRole('link', { name: 'Workflow' }).tap()
    await expect(workflowLanding.getByTestId('docs-heading')).toHaveText('Disposabl Workflow')
    await workflowLanding.getByRole('link', { name: 'code-review.md' }).tap()
    await expect(workflowLanding.getByTestId('docs-heading')).toHaveText('Disposabl Code Review')

    const app = await open('/docs/agent')
    const heading = app.getByTestId('docs-heading')
    await expect(heading).toHaveText('Disposabl Kit Documentation')
    await app.getByRole('link', { name: 'setup-and-theme.md' }).tap()
    await expect(heading).toHaveText('Setup, Identity & Theming')

    const decisionGuide = await open('/docs/agent/what-to-use-when')
    const decisionHeading = decisionGuide.getByTestId('docs-heading')
    await expect(decisionHeading).toHaveText('What to use when, on Disposabl')
    await decisionGuide.getByRole('link', { name: 'index.md' }).tap()
    await expect(decisionHeading).toHaveText('Disposabl Kit Documentation')
  },
  { targets: ['web'] },
)
