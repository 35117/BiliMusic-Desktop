import {hotChart} from '../../shared/hot-chart.mjs'

export const activate = hotChart('qq', {maxColumns: 1, initialVisibleRows: 5, span: 'auto'}, (sdk, options) =>
  sdk.http.request({
    url: 'https://u.y.qq.com/cgi-bin/musicu.fcg',
    method: 'POST',
    headers: {'content-type': 'application/json'},
    body: {
      comm: {ct: 24, cv: 0},
      hotkey: {module: 'music.musicsearch.HotkeyService', method: 'GetHotkeyForQQMusicMobile', param: {}}
    },
    responseType: 'json'
  }, options))
