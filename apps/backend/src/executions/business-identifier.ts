import type {
  EditorCanvasDocument,
  JsonValue,
  WorkbenchBusinessConfig,
} from '@workbench-workflow/contracts';

/** 只依据本次运行固化的 Start 快照和输入提取业务标识。 */
export function resolveRunBusinessIdentifier(
  canvas: EditorCanvasDocument | undefined,
  business: WorkbenchBusinessConfig | undefined,
  input: Record<string, JsonValue>,
): string | null {
  const start = canvas?.nodes.find((node) => node.kind === 'start');
  const config = start && business?.nodes[start.id];
  if (!config || config.kind !== 'start') return null;
  if (!('businessIdentifierField' in config)) return null;
  const fieldName = config.businessIdentifierField;
  if (typeof fieldName !== 'string' || !fieldName) return null;
  const value = input[fieldName];
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return null;
}
