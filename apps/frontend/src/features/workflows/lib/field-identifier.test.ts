import { describe, expect, it } from 'vitest'
import {
  VALID_IDENTIFIER_PATTERN,
  ensureUniqueIdentifier,
  generateFieldIdentifier,
  shouldAutoSyncIdentifier,
} from './field-identifier'

describe('field-identifier', () => {
  it('maps common Chinese business labels to semantic English identifiers', () => {
    expect(generateFieldIdentifier('审核意见')).toBe('review_comment')
    expect(generateFieldIdentifier('最终报告')).toBe('final_report')
    expect(generateFieldIdentifier('是否通过')).toBe('approved')
    expect(generateFieldIdentifier('业务日期')).toBe('business_date')
    expect(generateFieldIdentifier('KPI 归因分析')).toBe('kpi_attribution_analysis')
  })

  it('normalizes mixed English and symbols into valid identifiers', () => {
    const id = generateFieldIdentifier('Total Amount (RMB)')
    expect(id).toBe('total_amount_rmb')
    expect(VALID_IDENTIFIER_PATTERN.test(id)).toBe(true)
  })

  it('falls back to numbered prefix when no dictionary or ASCII token matches', () => {
    expect(generateFieldIdentifier('未知神秘词', [])).toBe('field_1')
    expect(generateFieldIdentifier('未知神秘词', ['field_1'])).toBe('field_2')
    expect(generateFieldIdentifier('未知神秘词', ['var_1'], 'var')).toBe('var_2')
  })

  it('appends numeric suffix to guarantee uniqueness among sibling names', () => {
    expect(
      generateFieldIdentifier('审核意见', ['review_comment', 'review_comment_2'])
    ).toBe('review_comment_3')
    expect(ensureUniqueIdentifier('123bad', ['field_123bad'])).toBe(
      'field_123bad_2'
    )
  })

  it('tracks whether technical identifier should auto-sync with label changes', () => {
    expect(
      shouldAutoSyncIdentifier({
        currentName: '',
        prevLabel: '',
      })
    ).toBe(true)

    expect(
      shouldAutoSyncIdentifier({
        currentName: 'field_1',
        prevLabel: '',
      })
    ).toBe(true)

    expect(
      shouldAutoSyncIdentifier({
        currentName: 'review_comment_2',
        prevLabel: '审核意见',
      })
    ).toBe(true)

    // 用户手动修改过标识后，不应再被业务名称覆盖
    expect(
      shouldAutoSyncIdentifier({
        currentName: 'customReviewerNote',
        prevLabel: '审核意见',
      })
    ).toBe(false)

    // 存量字段没有 label 但已有自定义英文标识，不应被覆盖
    expect(
      shouldAutoSyncIdentifier({
        currentName: 'insights',
        prevLabel: undefined,
      })
    ).toBe(false)
  })
})
