import seed from './musicLexiconSeed.json'

type MusicLexicon = {
  schemaVersion: number
  artists: string[]
  aliases: Record<string, string>
  hotSongs: Record<string, string>
}

const key = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

function index(lexicon: MusicLexicon) {
  const artists = new Map(lexicon.artists.map(artist => [key(artist), artist]))
  for (const [alias, artist] of Object.entries(lexicon.aliases)) artists.set(alias, artist)
  return {artists, hotSongs: new Map(Object.entries(lexicon.hotSongs))}
}

let active: ReturnType<typeof index> | undefined

export function loadMusicLexiconPayload(json: string) {
  const lexicon = JSON.parse(json) as MusicLexicon
  if (lexicon.schemaVersion === 1) active = index(lexicon)
}

export function preferArtistBeforeSong(left: string, right: string) {
  const {artists, hotSongs} = (active ??= index(seed))
  const l = key(left)
  const r = key(right)
  const leftArtist = artists.get(l)
  const rightArtist = artists.get(r)
  const leftMatch = !!leftArtist && hotSongs.get(r) === leftArtist
  const rightMatch = !!rightArtist && hotSongs.get(l) === rightArtist
  return leftMatch && !rightMatch
}
