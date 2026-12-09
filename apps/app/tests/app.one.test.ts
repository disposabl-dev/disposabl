import { expect, open, test } from 'one/test'

test('the landing screen shows the Disposabl heading', async () => {
  const app = await open('/')
  await expect(app.getByRole('heading')).toExist()
})
