import { expect, open, test } from 'one/test'

test('apps library placeholder still renders its heading', async () => {
  const app = await open('/apps')
  await expect(app.getByRole('heading')).toExist()
})

test('app chat placeholder still renders its heading', async () => {
  const app = await open('/apps/sample/chat')
  await expect(app.getByRole('heading')).toExist()
})

test('workspace chrome exposes an Apps link where the viewport allows the sidebar', async () => {
  const app = await open('/apps')
  const count = await app.getByRole('link', { name: 'Apps' }).count()
  expect(count >= 1).toBe(true)
})
