import { One } from 'one'

export async function openCheckout(url: string) {
  await One.Linking.open(url)
}
