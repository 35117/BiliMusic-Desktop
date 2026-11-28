import { Converter } from 'opencc-js/t2cn'

// Conversion is for comparison only. Displayed lyrics and their timings stay intact.
export const simplifiedLyricText = Converter({ from: 't', to: 'cn' })

const creditPatterns = [
  /^(?:作[词曲](?:OP|SP)?|[词曲]|词曲|编曲|制作人?|配唱制作)\s*[:：]/i,
  /^(?:演唱|和[音声]|吉他|贝[司斯]|鼓|弦乐(?:编写|监制|录音[师棚]?)?)\s*[:：]/i,
  /^(?:乐[队谱](?:监制)?|录[音影][师室棚]?|人声(?:录音[师棚]?|编辑))\s*[:：]/i,
  /^(?:混音(?:[&＆]母带)?|母带|发行|字幕)\s*[:：]/i,
  /^(?:lyrics?(?:\s*by)?|music\s*by)\s*[:：]/i,
]
export const isLyricCredit = (value: string) => creditPatterns.some(pattern => pattern.test(simplifiedLyricText(value).trim()))
