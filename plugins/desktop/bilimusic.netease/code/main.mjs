import {hotChart} from '../../shared/hot-chart.mjs'

export const activate = hotChart('netease', {maxColumns: 1, initialVisibleRows: 5, span: 'auto'}, (sdk, options) =>
  sdk.http.request({
    url: 'https://music.163.com/api/hotsearchlist/get',
    method: 'GET',
    responseType: 'json'
  }, options))
