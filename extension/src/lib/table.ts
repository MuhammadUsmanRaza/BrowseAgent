// Turns a result table into CSV (download) or TSV (clipboard: pastes into spreadsheet cells).
import type { Table } from '../agent/types'

// A cell starting with one of these is run as a formula by Excel and Sheets. Page text ends up
// in these cells, so a web page could plant one; a leading ' makes it plain text.
const FORMULA_START = /^[=+\-@\t\r]/

function safe(cell: string): string {
  return FORMULA_START.test(cell) ? `'${cell}` : cell
}

function csvCell(cell: string): string {
  const value = safe(cell)
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

export function toCsv(table: Table): string {
  // CRLF and a byte order mark: what RFC 4180 and Excel expect.
  const lines = [table.columns, ...table.rows].map((row) => row.map(csvCell).join(','))
  return `﻿${lines.join('\r\n')}\r\n`
}

export function toTsv(table: Table): string {
  const cell = (value: string) => safe(value).replace(/[\t\r\n]+/g, ' ')
  return [table.columns, ...table.rows].map((row) => row.map(cell).join('\t')).join('\n')
}

/** "Find the price of the Pro plan" -> "find-the-price-of-the-pro-plan.csv" */
export function fileName(task: string): string {
  const base = task.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50)
  return `${base || 'browseagent-result'}.csv`
}
