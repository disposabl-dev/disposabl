import { expect, open, test } from 'one/test'

test('sign-in shows a heading, username field, and submit button', async () => {
  const app = await open('/sign-in')
  await expect(app.getByRole('heading')).toExist()
  await expect(app.getByRole('textbox', { name: 'Username' })).toExist()
  await expect(app.getByRole('button', { name: 'Continue' })).toExist()
})

test('sign-in shows the password field and Google option', async () => {
  const app = await open('/sign-in')
  await expect(app.getByRole('textbox', { name: 'Password' })).toExist()
  await expect(app.getByRole('button', { name: 'Continue with Google' })).toExist()
  await expect(app.getByRole('button', { name: 'Create an account' })).toExist()
})
