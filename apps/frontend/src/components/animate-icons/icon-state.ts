import { createContext, useContext } from 'react'

export type AnimatedIconState = 'idle' | 'loading' | 'done'

export interface AnimatedIconContextValue {
  hovered: boolean
  state: AnimatedIconState
}

export const AnimatedIconContext = createContext<AnimatedIconContextValue>({
  hovered: false,
  state: 'idle',
})

export function useAnimatedIconContext(): AnimatedIconContextValue {
  return useContext(AnimatedIconContext)
}
