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

test('rejects malformed and oversized chapter lines without ambiguous backtracking', () => {
  deepStrictEqual(readEditedChapters('12:34\t标题'), [{startMs: 754_000, title: '标题'}])
  deepStrictEqual(readEditedChapters('1:23   标题'), [{startMs: 83_000, title: '标题'}])
  for (const timeline of ['1:2 标题', '1:60 标题', '1:2:3 标题', '1234:56 标题', '1:23', '1:23 ', '-1:23 标题', '1:23:456 标题']) {
    throws(() => readEditedChapters(timeline), /分:秒 标题/, timeline)
  }
  throws(() => readEditedChapters('1:60:00 标题'), /分:秒 标题/)
  throws(() => readEditedChapters(`1:23 ${'标'.repeat(161)}`), /标题过长/)
  throws(() => readEditedChapters(`${'9'.repeat(100000)}:00 标题`), /分:秒 标题/)
  throws(() => readEditedChapters(`1:${'9'.repeat(100000)} 标题`), /分:秒 标题/)
})
