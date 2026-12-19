import { One } from 'one'

export function openCheckout(url: string) {
  return One.Linking.open(url)
}
