import {PluginError} from '@bilimusic/plugin-sdk'

const inputTypes = ['text/tab-separated-values', 'text/plain']
const outputTypes = ['text/csv']
const inputLimit = 1024 * 1024

export function convertTsv(value) {
  return value.split(/\r?\n/).map(row => row.split('\t').map(cell => /[",\r\n]/.test(cell)
    ? `"${cell.replaceAll('"', '""')}"`
    : cell).join(',')).join('\r\n')
}

export function activate(sdk) {
  const documents = new Map()
  sdk.commands.bind('open', () => sdk.views.open('converter'))
  sdk.views.on('closed', ({value}) => documents.delete(value.instance))
  sdk.views.handle('converter', {
    async select(_, window) {
      const [selection] = await sdk.files.pick({mode: 'open', types: inputTypes})
      if (!selection) throw new PluginError('user_cancelled', '未选择文件')
      try {
        if (selection.size > inputLimit) throw new PluginError('limit_exceeded', '文件最大支持 1 MB')
        const {limits: {fileChunkBytes}} = await sdk.host.getInfo()
        const parts = []
        let offset = 0
        while (offset <= inputLimit) {
          const length = Math.min(inputLimit + 1 - offset, fileChunkBytes)
          const bytes = await sdk.files.read(selection.file, {offset, length})
          offset += bytes.length
          if (offset > inputLimit) throw new PluginError('limit_exceeded', '文件最大支持 1 MB')
          parts.push(bytes)
          if (bytes.length < length) break
        }
        const combined = new Uint8Array(offset)
        let index = 0
        for (const part of parts) {
          combined.set(part, index)
          index += part.length
        }
        const csv = convertTsv(new TextDecoder('utf-8', {fatal: true}).decode(combined))
        const name = selection.name.replace(/\.[^.]+$/, '')
        documents.set(window, {csv, name})
        return {name: selection.name, preview: csv.slice(0, 8000)}
      } finally {
        await sdk.files.release(selection.file)
      }
    },
    async export(_, window) {
      const data = documents.get(window)
      if (!data) throw new PluginError('not_found', '请先读取一个表格')
      const [output] = await sdk.files.pick({mode: 'save', types: outputTypes, suggestedName: `${data.name}.csv`})
      if (!output) throw new PluginError('user_cancelled', '未选择保存位置')
      try {
        const {limits: {fileChunkBytes}} = await sdk.host.getInfo()
        const csv = new TextEncoder().encode(data.csv)
        for (let offset = 0; offset < csv.length || offset === 0; offset += fileChunkBytes) {
          const end = Math.min(offset + fileChunkBytes, csv.length)
          await sdk.files.write(output.file, csv.subarray(offset, end), {offset, commit: end === csv.length})
        }
        return 'CSV 已导出'
      } finally {
        await sdk.files.release(output.file)
      }
    },
    async copy(_, window) {
      const data = documents.get(window)
      if (!data) throw new PluginError('not_found', '请先读取一个表格')
      if (await sdk.host.requestPermission('clipboard.write') === 'denied') throw new PluginError('permission_denied', '未授权写入剪贴板')
      await sdk.clipboard.write({type: 'text', value: data.csv})
      return 'CSV 已复制'
    }
  })
}
