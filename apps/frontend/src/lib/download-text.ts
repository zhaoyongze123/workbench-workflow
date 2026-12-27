/** 下载当前页面已经取得的文本，外部文件继续沿用原链接的访问权限。 */
export function downloadText(
  rawName: string,
  suffix: string,
  type: string,
  content: string
) {
  const safeBase =
    rawName
      .replace(/[\\/:*?"<>|]/g, '-')
      .replace(/\s+/g, '-')
      .slice(0, 80) || 'result'
  const fileName = safeBase + suffix
  const blob = new Blob([content], { type: type + ';charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
