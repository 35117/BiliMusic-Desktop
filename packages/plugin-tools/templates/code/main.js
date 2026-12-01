import {PluginError} from '@bilimusic/plugin-sdk'
import {readEditedChapters} from './timeline.js'

export function activate(sdk) {
  sdk.commands.bind('edit', async () => sdk.views.open('editor'))
  sdk.views.handle('editor', {
    load: () => sdk.chapters.readCurrent(),
    async save(payload) {
      if (typeof payload?.editToken !== 'string' || typeof payload?.timeline !== 'string') {
        throw new PluginError('invalid_argument', '章节草稿格式无效')
      }
      let entries
      try {
        entries = readEditedChapters(payload.timeline)
      } catch (error) {
        throw new PluginError('invalid_argument', error.message)
      }
      return sdk.chapters.commit({editToken: payload.editToken, entries})
    }
  })
}
