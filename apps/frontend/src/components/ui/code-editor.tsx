/**
 * Adapted from vercel-labs/workflow-builder-template
 * components/ui/code-editor.tsx (Apache-2.0).
 * Copyright 2025 Vercel, Inc.
 *
 * 本地改动：主题改用 shadcn-admin 的 ThemeProvider（cookie + class 切换）；
 * Monaco 使用本地打包实例与本地 worker，避免运行时依赖 CDN。
 */
import MonacoEditor, {
  loader,
  type EditorProps,
  type OnMount,
} from '@monaco-editor/react'
import * as monaco from 'monaco-editor'
// monaco-editor 0.58 的 exports 映射为 ./esm/vs/*，因此子路径不带 esm/vs 前缀
import editorWorker from 'monaco-editor/editor/editor.worker.js?worker'
import jsonWorker from 'monaco-editor/language/json/json.worker.js?worker'
import { useTheme } from '@/context/theme-provider'
import { vercelDarkTheme } from '@/lib/monaco-theme'

// 本地打包 worker，保证离线/内网环境下编辑器可用
;(self as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = {
  getWorker(_workerId: string, label: string) {
    if (label === 'json') {
      return new jsonWorker()
    }
    return new editorWorker()
  },
}

loader.config({ monaco })

/** 代码编辑器（JSON / 文本只读展示与可编辑场景复用） */
export function CodeEditor(props: EditorProps) {
  const { resolvedTheme } = useTheme()

  const handleEditorMount: OnMount = (editor, monacoInstance) => {
    monacoInstance.editor.defineTheme('vercel-dark', vercelDarkTheme)
    monacoInstance.editor.setTheme(
      resolvedTheme === 'dark' ? 'vercel-dark' : 'light'
    )

    props.onMount?.(editor, monacoInstance)
  }

  return (
    <MonacoEditor
      {...props}
      onMount={handleEditorMount}
      theme={resolvedTheme === 'dark' ? 'vercel-dark' : 'light'}
    />
  )
}
