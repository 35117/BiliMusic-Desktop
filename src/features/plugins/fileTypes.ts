const mimeExtensions: Readonly<Record<string, readonly string[]>> = {
  'text/plain': ['txt'],
  'text/tab-separated-values': ['tsv'],
  'text/csv': ['csv'],
  'text/markdown': ['md', 'markdown'],
  'application/json': ['json'],
  'application/pdf': ['pdf'],
  'application/zip': ['zip'],
  'audio/aac': ['aac'],
  'audio/flac': ['flac'],
  'audio/mp4': ['m4a'],
  'audio/mpeg': ['mp3'],
  'audio/ogg': ['ogg', 'oga', 'opus'],
  'audio/wav': ['wav'],
  'audio/webm': ['weba'],
  'audio/x-aiff': ['aiff', 'aif'],
  'image/avif': ['avif'],
  'image/gif': ['gif'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/webp': ['webp'],
  'video/mp4': ['mp4', 'm4v'],
  'video/webm': ['webm']
}

export function fileExtensions(type: string): readonly string[] {
  const normalized = type.toLowerCase()
  if (/^\.?[a-z0-9]{1,12}$/.test(normalized)) return [normalized.replace(/^\./, '')]
  const category = /^(audio|image|video|text)\/\*$/.exec(normalized)?.[1]
  if (category)
    return Object.entries(mimeExtensions)
      .filter(([mime]) => mime.startsWith(category + '/'))
      .flatMap(([, extensions]) => extensions)
  return Object.prototype.hasOwnProperty.call(mimeExtensions, normalized) ? mimeExtensions[normalized] : []
}

export function matchesExtension(name: string, extensions: readonly string[]) {
  const lower = name.toLowerCase()
  return !extensions.length || extensions.some(extension => lower.endsWith('.' + extension))
}
