import { expect, it } from 'vitest'
import { fileName, toCsv, toTsv } from './table'

const table = {
  columns: ['Plan', 'Price', 'Note'],
  rows: [
    ['Pro', '$29', 'Most "popular", billed monthly'],
    ['Team', '=HYPERLINK("http://evil.example")', 'line one\nline two'],
    ['-1', '+1', '@SUM(A1)'],
  ],
}

it('writes RFC 4180 CSV that Excel opens', () => {
  expect(toCsv(table)).toBe(
    '﻿Plan,Price,Note\r\n' +
      'Pro,$29,"Most ""popular"", billed monthly"\r\n' +
      `Team,"'=HYPERLINK(""http://evil.example"")","line one\nline two"\r\n` +
      "'-1,'+1,'@SUM(A1)\r\n",
  )
})

it('writes TSV for pasting into a spreadsheet', () => {
  expect(toTsv(table)).toBe(
    'Plan\tPrice\tNote\nPro\t$29\tMost "popular", billed monthly\n' +
      `Team\t'=HYPERLINK("http://evil.example")\tline one line two\n'-1\t'+1\t'@SUM(A1)`,
  )
})

it('makes a safe file name', () => {
  expect(fileName('Find the price of the Pro plan!')).toBe('find-the-price-of-the-pro-plan.csv')
  expect(fileName('../../etc/passwd')).toBe('etc-passwd.csv')
  expect(fileName('???')).toBe('browseagent-result.csv')
})
