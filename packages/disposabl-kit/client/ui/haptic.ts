import { One } from 'one'

export const hapticSelection = () => {
  try {
    One.Haptics.selection()
  } catch {
    return
  }
}
