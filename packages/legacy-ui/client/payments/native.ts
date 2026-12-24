import { One } from 'one'

export function subscribeActive(cb: () => void) {
  return One.AppState.subscribe((state) => {
    if (state === 'active') cb()
  })
}

export const openExternalUrl = (url: string) => One.Linking.open(url)
