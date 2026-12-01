export * from 'fixture-real-tauri'
import {invoke as nativeInvoke} from 'fixture-real-tauri'

const profile = {loggedIn: true, userId: 99, name: '本机验收'}
const source = {id: 'native-qa-source', provider: 'netease', providerUid: '99', name: '本机验收', nickname: '本机验收', credentialToken: 'native-qa-opaque', lastRefreshState: 'ready'}
const rows = Array.from({length: 18}, (_, index) => ({
  bvid: 'BV' + String(index + 1).padStart(10, '0'),
  title: '本机视频 · ' + (index + 1),
  uploaderName: '测试作者',
  durationSeconds: 180,
  playCount: 1000,
  description: '',
  coverUrl: 'https://i0.hdslb.com/bfs/native-qa/' + (index === 0 ? 'slow' : 'fast') + '.jpg'
}))
const songs = Array.from({length: 31}, (_, index) => ({
  id: index + 100,
  name: '本机歌曲 · ' + (index + 1),
  dt: 200000,
  ar: [{name: '测试歌手'}],
  al: {name: '测试专辑', picUrl: 'https://p1.music.126.net/native-qa/' + (index === 0 ? 'slow' : 'fast') + '.jpg'}
}))

export async function invoke(command, args, options) {
  if (command === 'bili_account_profile') return profile
  if (command === 'recommendation_sources') return [source]
  if (command === 'recommendation_daily') return null
  if (command === 'extension_service') {
    if (args.route === 'netease.daily-songs') return {status: 200, data: {data: {dailySongs: songs}}}
    if (args.route === 'bilibili.personalized-feed')
      return {
        status: 200,
        data: {
          item: rows.map(row => ({
            bvid: row.bvid,
            goto: 'av',
            duration: row.durationSeconds,
            title: row.title,
            owner: {name: row.uploaderName},
            stat: {view: row.playCount},
            pic: row.coverUrl
          }))
        }
      }
  }
  if (command === 'bili_search' || command === 'bili_search_videos') {
    return {items: rows.slice(0, 5), page: 1, pageSize: 20, total: 5}
  }
  return nativeInvoke(command, args, options)
}
