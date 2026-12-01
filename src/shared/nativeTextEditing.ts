const textInputTypes = new Set(['text', 'search', 'url', 'tel', 'email', 'password', 'number'])
const editableContent = '[contenteditable=""],[contenteditable="true" i],[contenteditable="plaintext-only" i]'

export function isNativeTextInteraction(target: EventTarget | null) {
  if (!(target instanceof Element)) return false
  const input = target.closest<HTMLInputElement>('input')
  if (input) return textInputTypes.has(input.type)
  return Boolean(target.closest(`textarea,${editableContent},[data-native-text-selection]`))
}

export function suppressBrowserContextMenu(event: MouseEvent, mobile: boolean) {
  if (!mobile || !isNativeTextInteraction(event.target)) event.preventDefault()
}
