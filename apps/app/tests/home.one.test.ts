import { expect, open, test } from 'one/test'

test('the counter increments', async () => {
  const app = await open('/')
  await app.getByRole('button', { name: 'Count 0' }).tap()
  await expect(app.getByRole('button', { name: 'Count 1' })).toExist()
})

test('the ping button is present', async () => {
  const app = await open('/')
  await expect(app.getByRole('button', { name: 'Ping' })).toExist()
})
