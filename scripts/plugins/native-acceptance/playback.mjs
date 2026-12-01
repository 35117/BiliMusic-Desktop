// A silent PCM track served through the same isolated, loopback-only fixture.
const samples = 16000 * 25
const wav = Buffer.alloc(44 + samples * 2)
wav.write('RIFF')
wav.writeUInt32LE(wav.length - 8, 4)
wav.write('WAVEfmt ', 8)
wav.writeUInt32LE(16, 16)
wav.writeUInt16LE(1, 20)
wav.writeUInt16LE(1, 22)
wav.writeUInt32LE(16000, 24)
wav.writeUInt32LE(32000, 28)
wav.writeUInt16LE(2, 32)
wav.writeUInt16LE(16, 34)
wav.write('data', 36)
wav.writeUInt32LE(wav.length - 44, 40)

export function servePlayback(request, response) {
  const headers = {'content-type': 'audio/wav', 'accept-ranges': 'bytes'}
  const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '')
  const start = range ? Number(range[1]) : 0
  const end = range?.[2] ? Math.min(wav.length - 1, Number(range[2])) : wav.length - 1
  if (start > end) return response.writeHead(416, {'content-range': `bytes */${wav.length}`}).end()
  const bytes = wav.subarray(start, end + 1)
  if (range) headers['content-range'] = `bytes ${start}-${end}/${wav.length}`
  response.writeHead(range ? 206 : 200, {...headers, 'content-length': bytes.length}).end(request.method === 'HEAD' ? undefined : bytes)
}
