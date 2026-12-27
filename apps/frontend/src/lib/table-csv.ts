import Papa from 'papaparse'

/** 采用所有行的列并集，保留嵌套值。表头和文本都可能来自外部输入，交给库转义公式。 */
export function tableCsv(rows: Record<string, unknown>[]) {
  const fields = Array.from(new Set(rows.flatMap((row) => Object.keys(row))))
  const data = rows.map((row) =>
    fields.map((key) => {
      const value = Object.prototype.hasOwnProperty.call(row, key)
        ? row[key]
        : null
      return value !== null && typeof value === 'object'
        ? JSON.stringify(value)
        : value
    })
  )
  return (
    '\uFEFF' +
    Papa.unparse(
      { fields, data },
      {
        escapeFormulae: /^(?:[\t\r\n]|\s*[=+\-@＝＋－＠])/,
      }
    )
  )
}
