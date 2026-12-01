import {deepStrictEqual, throws} from 'node:assert/strict'
import test from 'node:test'
import {readEditedChapters} from '../code/timeline.js'

test('reads plugin-owned chapter syntax', () => {
  deepStrictEqual(readEditedChapters('0:00 第一章\n1:02:03 第二章'), [
    {startMs: 0, title: '第一章'}, {startMs: 3_723_000, title: '第二章'}
  ])
  deepStrictEqual(readEditedChapters(''), null)
  throws(() => readEditedChapters('0:05 第一章\n0:01 第二章'), /晚于上一行/)
})
