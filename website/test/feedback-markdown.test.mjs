import test from 'node:test'
import assert from 'node:assert/strict'
import {formatFeedbackMarkdown} from '../public/feedback-markdown.js'

const origin = 'https://bilimusic.cn'
const id = '12345678-1234-4123-8222-123456789abc'
const created = '2026-11-29T02:00:00.000Z'
const replied = '2026-11-29T03:00:00.000Z'
const followed = '2026-11-29T04:00:00.000Z'
const completed = '2026-11-29T05:00:00.000Z'
const confirmed = '2026-11-29T06:00:00.000Z'

test('exports the heading, full metadata, device environment and absolute admin links', () => {
  const item = {
    id,
    title: '播放中断',
    status: 'resolved',
    category: 'bug',
    platform: 'Android Large Screen',
    version: '1.2.3',
    created_at: created,
    status_changed_at: completed,
    message: '断开网络后停止播放。\n进度条停止刷新。',
    contact_email: 'sample@example.com',
    bilibili_uid: '123',
    contact: '其他渠道',
    environment: {system: 'Android 12', systemBuild: 'SP1A.210812.016', deviceModel: '测试车机', architecture: 'arm64-v8a', webview: '120.0', webviewPackage: 'com.android.webview', apiLevel: 31, largeScreen: true},
    images: [{id: 'image-1'}, {id: 'image-2'}]
  }
  assert.equal(
    formatFeedbackMarkdown(item, origin),
    [
      '# 播放中断',
      '',
      '## 基础信息',
      '',
      `- 反馈编号：${id}`,
      '- 处理状态：已完成',
      '- 分类：遇到问题',
      '- 使用平台与版本：车机 / TV / 1.2.3',
      `- 提交时间：${created}`,
      `- 状态更新时间：${completed}`,
      `- 后台链接：<${origin}/admin/feedback?id=${id}>`,
      '- 回复邮箱：sample@example.com',
      '- B 站 UID：123',
      '- 其他联系方式：其他渠道',
      '',
      '## 反馈描述',
      '',
      '```',
      '断开网络后停止播放。',
      '进度条停止刷新。',
      '```',
      '',
      '## 设备环境',
      '',
      '- 系统：Android 12',
      '- 系统构建：SP1A.210812.016',
      '- 设备型号：测试车机',
      '- 应用架构：arm64-v8a',
      '- WebView：120.0',
      '- WebView 包：com.android.webview',
      '- 系统 API：31',
      '- 应用形态：车机 / TV',
      '',
      '## 截图',
      '',
      '共 2 张',
      '',
      `1. <${origin}/api/v1/admin/feedback/${id}/images/image-1>`,
      `2. <${origin}/api/v1/admin/feedback/${id}/images/image-2>`,
      ''
    ].join('\n')
  )
})

test('omits blank fields and sections while preserving false and zero', () => {
  const item = {
    title: '反馈',
    message: '',
    contact_email: '',
    bilibili_uid: null,
    contact: ' \r\n ',
    platform: '',
    version: ' ',
    status_changed_at: null,
    environment: {system: ''},
    diagnostic: {operation: '', records: []},
    original_message: null,
    images: [],
    resolutions: [],
    replies: [],
    follow_ups: [],
    notes: []
  }
  assert.equal(formatFeedbackMarkdown(item, origin), '# 反馈\n\n## 反馈描述\n')
  assert.match(formatFeedbackMarkdown({...item, environment: {largeScreen: false, apiLevel: 0}}, origin), /## 设备环境\n\n- 系统 API：0\n- 应用形态：普通版\n$/)
})

test('shows only changed original fields and keeps the current description first', () => {
  const item = {title: '新标题', category: 'suggestion', message: '新描述', original_title: '旧标题', original_category: 'bug', original_message: '旧描述'}
  const result = formatFeedbackMarkdown(item, origin)
  assert.match(result, /## 反馈描述\n\n```\n新描述\n```\n\n### 原始反馈\n\n- 原始标题：旧标题\n- 原始分类：遇到问题\n\n```\n旧描述\n```/)
  assert.doesNotMatch(formatFeedbackMarkdown({...item, original_title: item.title, original_category: item.category, original_message: item.message}, origin), /原始反馈/)
  assert.match(formatFeedbackMarkdown({...item, original_title: null, original_category: item.category}, origin), /### 原始反馈\n\n```\n旧描述/)
})

test('exports diagnostics in report order and collaboration history in chronological order', () => {
  const diagnostic = {
    operation: 'operation-id',
    records: [
      {at: Date.parse(followed), build: '1.2.3-beta.4', event: {area: 'playback', step: 'play', outcome: 'failed', code: 'TIMEOUT', bvid: 'BV1234567890', cid: 42, elapsedMs: 0, http: 504}},
      {at: Date.parse(created), build: '1.2.3-beta.4', event: {area: 'plugin', step: 'plugin-load', outcome: 'started', pluginId: 'sample.plugin', pluginVersion: '0.1.0'}}
    ]
  }
  const item = {
    id,
    title: '反馈',
    diagnostic,
    resolutions: [
      {answer: 'resolved', answeredAt: confirmed, completedAt: completed},
      {answer: 'unresolved', answeredAt: followed, completedAt: replied, reason: '仍然中断'}
    ],
    replies: [
      {id: 'z', created_at: followed, body: '下一版修复'},
      {id: 'a', created_at: replied, body: '请提供截图'}
    ],
    follow_ups: [{id: 'b', created_at: followed, images: [{id: 'extra'}], diagnostic, body: '如图'}],
    notes: [
      {id: 'b', author: '乙', created_at: followed, body: '已确认'},
      {id: 'a', author: '甲', created_at: created, body: '待核查'}
    ]
  }
  const result = formatFeedbackMarkdown(item, origin)
  assert.ok(
    result.includes(
      [
        '## 诊断记录',
        '',
        '- operation：operation-id',
        '',
        `1. 时间：${followed} · 模块：播放 · 阶段：play · 结果：失败 · 版本：1.2.3-beta.4 · 错误码：TIMEOUT · BV：BV1234567890 · CID：42 · 耗时（毫秒）：0 · HTTP：504`,
        `2. 时间：${created} · 模块：插件 · 阶段：plugin-load · 结果：开始 · 版本：1.2.3-beta.4 · 插件 ID：sample.plugin · 插件版本：0.1.0`
      ].join('\n')
    )
  )
  assert.ok(result.includes(`## 截图\n\n共 1 张\n\n1. <${origin}/api/v1/admin/feedback/${id}/images/extra>`))
  assert.ok(result.includes(['## 用户确认', '', `### 用户反馈未解决 · ${followed}`, '', `- 完成时间：${replied}`, '', '```', '仍然中断', '```', '', `### 用户已确认解决 · ${confirmed}`, '', `- 完成时间：${completed}`].join('\n')))
  assert.ok(result.includes(['## 反馈对话', '', `### 开发者回复 · ${replied}`, '', '```', '请提供截图', '```', '', `### 用户补充 · ${followed}`, '', '```', '如图', '```', '', '- 补充截图：1 张', '- 补充诊断：2 条', '', `### 开发者回复 · ${followed}`, '', '```', '下一版修复', '```'].join('\n')))
  assert.ok(result.endsWith(['## 内部备注', '', `### 甲 · ${created}`, '', '```', '待核查', '```', '', `### 乙 · ${followed}`, '', '```', '已确认', '```', ''].join('\n')))
  assert.equal(item.notes[0].author, '乙')
  assert.equal(item.resolutions[0].answer, 'resolved')
})

test('preserves multiline content and fences literal backticks in every text block', () => {
  const body = '第一行\r\n```js\r\nexample()\r\n```\r\n````\n# 标题'
  const literal = '`````\n' + body.replaceAll('\r\n', '\n') + '\n`````'
  const item = {
    title: '[问题](https://example.com)\r\n# 下一行',
    contact: '地址\r详情',
    message: body,
    original_message: '```',
    resolutions: [{answer: 'unresolved', reason: body}],
    replies: [{body}],
    notes: [{author: '*署名*', body}]
  }
  const result = formatFeedbackMarkdown(item, origin)
  assert.ok(result.startsWith('# \\[问题\\](https://example.com) \\# 下一行\n'))
  assert.ok(result.includes('- 其他联系方式：地址 详情'))
  assert.ok(result.includes('\n### \\*署名\\*\n'))
  assert.ok(result.includes('### 原始反馈\n\n````\n```\n````'))
  assert.equal(result.split(literal).length - 1, 4)
  assert.doesNotMatch(result, /\r/)
})
