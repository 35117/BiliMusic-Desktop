import {hotChart} from '../../shared/hot-chart.mjs'

export const activate = hotChart('bilibili', {maxColumns: 2, span: 'full'}, (sdk, options) =>
  sdk.accounts.request({route: 'bilibili.hotsearch'}, options))
