export type StoryKeyAction = 'prev' | 'next' | 'pause' | 'close'
export function useStoryKeyboard(_active: boolean, _onAction: (a: StoryKeyAction) => void) {}
