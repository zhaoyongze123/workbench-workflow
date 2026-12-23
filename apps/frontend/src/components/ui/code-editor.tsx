/**
 * Adapted from vercel-labs/workflow-builder-template
 * components/ui/code-editor.tsx (Apache-2.0).
 * Copyright 2025 Vercel, Inc.
 *
 * 本地改动：主题改用 shadcn-admin 的 ThemeProvider（cookie + class 切换）；
 * Monaco 使用本地打包实例与本地 worker，避免运行时依赖 CDN；
 * 仅引入编辑器核心 API + JSON 语言支持，不加载 TypeScript/CSS/HTML 等未使用的语言包。
 */
import MonacoEditor, {
  loader,
  type EditorProps,
  type OnMount,
} from '@monaco-editor/react'
import * as monaco from 'monaco-editor/editor/editor.api.js'
// JSON 语言与 worker 支持（本项目仅用于 JSON 展示与规则编辑）
import 'monaco-editor/languages/features/json/register.js'
// editor.api 不含 standalone 侧的服务注册，补齐编辑器贡献所需单例服务
import 'monaco-editor/editor/contrib/codelens/browser/codeLensCache.js'
import 'monaco-editor/editor/contrib/inlayHints/browser/inlayHintsController.js'
import 'monaco-editor/editor/common/services/treeViewsDndService.js'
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
