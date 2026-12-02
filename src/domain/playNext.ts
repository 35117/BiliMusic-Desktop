export type PlayNextEntry = {id: string; ticket: number}

export function nextRequestedId(entries: PlayNextEntry[] | undefined, queue: readonly {id: string}[], currentId?: string) {
  if (!entries?.length) return undefined
  const available = new Set(queue.map(track => track.id))
  return entries.find(entry => entry.id !== currentId && available.has(entry.id))?.id
}
