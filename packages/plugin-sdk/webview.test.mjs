import {equal} from 'node:assert/strict'
import test from 'node:test'
import {meetsWebViewMinimum, validMinimumWebView} from './webview.mjs'

const acceptsVersion = version => validMinimumWebView({macos: version}, ['macos'], [{name: 'views.open'}])

test('webview versions accept the same 1-6 component shapes as the previous pattern', () => {
  for (const version of ['1', '1.0', '1.0.0', '12.34.56', '999999999', '999999999.0.999999999',
    '1.0.0.256', '1.2.3.400.5', '1.2.3.400.5.6', '123456789.123456789.123456789']) {
    equal(acceptsVersion(version), true, `expected ${JSON.stringify(version)} to be accepted`)
  }
  for (const version of ['', '0', '0.1', '01.2', '1.01', '1.2.03', '1.', '.1', '1..2', '1.2.3.4.5.6.7',
    '1234567890', '1.1234567890', '1234567890.0', 'a.b', '-1', '1.-2', '1.0\n', ' 1.0', '1.0 ', '\t1.0',
    '1.0.0.0.0.0.0', null, 1.5, undefined]) {
    equal(acceptsVersion(version), false, `expected ${JSON.stringify(version)} to be rejected`)
  }
  equal(acceptsVersion('1'.repeat(100_000)), false)
  equal(acceptsVersion(`1${'.0'.repeat(100_000)}`), false)
  equal(acceptsVersion(`${'1'.repeat(100_000)}.0`), false)
  equal(acceptsVersion(`${1}.${'0'.repeat(100_000)}.0`), false)
  equal(acceptsVersion('1'.repeat(9)), true)
  equal(acceptsVersion(`1.${'9'.repeat(9)}`), true)
})

test('webview minimum comparison keeps its component-wise semantics', () => {
  equal(meetsWebViewMinimum('1.0.0', undefined), true)
  equal(meetsWebViewMinimum('1.0.0', '1.0.0'), true)
  equal(meetsWebViewMinimum('2.0', '1.9.9'), true)
  equal(meetsWebViewMinimum('1.9.9', '2.0'), false)
  equal(meetsWebViewMinimum('1.0', '1.0.1'), false)
  equal(meetsWebViewMinimum('1.0.0.256', '1.0'), true)
  equal(meetsWebViewMinimum('1.0', '1.0.0.0.0.0'), true)
  equal(meetsWebViewMinimum('01.0', '1.0'), false)
  equal(meetsWebViewMinimum('1.0', '1.0\n'), false)
})
