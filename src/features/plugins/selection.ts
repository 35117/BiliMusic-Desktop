import type {Track} from '../../domain/track'
import type {Playlist} from '../../domain/library'
import {accountEpoch} from '../../services/accountScope'
import {requireRandomUuid} from '../../shared/randomUuid'
import {failure, type Call, type PluginSession} from './context'

export type ExtensionSelection = {tracks: Track[]; playlist?: Playlist}
const active = new Map<string, {selection: ExtensionSelection; plugin: string; epoch: number}>()

export function holdSelection(plugin: string, selection: ExtensionSelection) {
  const id = requireRandomUuid()
  active.set(id, {selection: {...selection, tracks: selection.tracks.slice(0, 2_000)}, plugin, epoch: accountEpoch()})
  return {id, release: () => active.delete(id)}
}

export function resolveSelection(session: PluginSession, call: Call) {
  const id = call.args[0]
  const item = typeof id === 'string' && id === call.context.selection ? active.get(id) : undefined
  if (!item || item.plugin !== session.manifest.id || item.epoch !== accountEpoch()) failure('stale_context', '这个选区已失效')
  return item.selection
}
