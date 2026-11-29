import { createContext, useContext } from 'react'

export type FeedbackEntry = { title?: string; operation?: string }
export const FeedbackEntryContext = createContext<(entry?: FeedbackEntry) => void>(() => {})
export const useOpenFeedback = () => useContext(FeedbackEntryContext)
