import { expect, open, test } from 'one/test'

test(
  'agent guides link to the rendered pages and back to the kit index',
  async () => {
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
