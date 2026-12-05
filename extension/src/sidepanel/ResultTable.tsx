import { useState } from 'react'
import type { Table } from '../agent/types'
import { fileName, toCsv, toTsv } from '../lib/table'

const small = 'rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs font-medium hover:bg-slate-100'

/** A result table with CSV download and copy. React escapes every cell. */
export function ResultTable({ table, task }: { table: Table; task: string }) {
  const [copied, setCopied] = useState('')

  function download() {
    const url = URL.createObjectURL(new Blob([toCsv(table)], { type: 'text/csv;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = fileName(task)
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(toTsv(table))
      setCopied('Copied. Paste it into a spreadsheet.')
    } catch {
      setCopied('Could not copy. Use Download CSV instead.')
    }
  }

  return (
    <div className="mt-3">
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm" data-testid="result-table">
          <thead>
            <tr>{table.columns.map((c, i) => <th key={i} className="pr-3 font-medium">{c}</th>)}</tr>
          </thead>
          <tbody>
            {table.rows.map((row, i) => (
              <tr key={i}>{row.map((cell, j) => <td key={j} className="pr-3">{cell}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-2 flex items-center gap-2">
        <button type="button" className={small} onClick={download}>Download CSV</button>
        <button type="button" className={small} onClick={copy}>Copy table</button>
        {copied && <span role="status" className="text-xs text-slate-600">{copied}</span>}
      </div>
    </div>
  )
}
