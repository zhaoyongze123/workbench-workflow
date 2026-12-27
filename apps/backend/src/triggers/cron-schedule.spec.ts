import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import {
  cronMatches,
  parseCronExpression,
  previewSchedule,
} from './cron-schedule.js';

describe('cron schedule preview', () => {
  it('uses the existing five-field OR semantics for day-of-month and weekday', () => {
    expect(
      cronMatches('0 9 15 * 1', new Date('2025-09-15T09:00:00.000Z'), 'UTC'),
    ).toBe(true);
    expect(
      cronMatches('0 9 15 * 1', new Date('2025-09-08T09:00:00.000Z'), 'UTC'),
    ).toBe(true);
    expect(
      cronMatches('0 9 15 * 1', new Date('2025-09-09T09:00:00.000Z'), 'UTC'),
    ).toBe(false);
  });

  it('returns the next three localized dates and weekdays in the selected zone', () => {
    const occurrences = previewSchedule(
      '0 9 * * 1-5',
      'Asia/Shanghai',
      new Date('2025-01-03T02:00:00.000Z'),
    );

    expect(occurrences).toHaveLength(3);
    expect(occurrences.map((item) => item.weekday)).toEqual([
      '星期一',
      '星期二',
      '星期三',
    ]);
    expect(occurrences[0]).toMatchObject({
      at: '2025-01-06T01:00:00.000Z',
      localDateTime: '2025/01/06 09:00',
    });
  });

  it('applies the timezone DST transition when finding occurrences', () => {
    const occurrences = previewSchedule(
      '30 2 * * *',
      'America/New_York',
      new Date('2025-03-08T12:00:00.000Z'),
    );

    expect(occurrences.map((item) => item.at)).toEqual([
      '2025-03-10T06:30:00.000Z',
      '2025-03-11T06:30:00.000Z',
      '2025-03-12T06:30:00.000Z',
    ]);
  });

  it('fires both repeated wall-clock times when DST ends, matching the minute scheduler', () => {
    expect(
      cronMatches(
        '30 1 * * *',
        new Date('2025-11-02T05:30:00.000Z'),
        'America/New_York',
      ),
    ).toBe(true);
    expect(
      cronMatches(
        '30 1 * * *',
        new Date('2025-11-02T06:30:00.000Z'),
        'America/New_York',
      ),
    ).toBe(true);
  });

  it('回拨的两次同名时刻与实际调度一致，过期时刻不会再列出', () => {
    const dates = (at: string) =>
      previewSchedule('30 1 * * *', 'America/New_York', new Date(at)).map(
        (item) => item.at,
      );
    expect(dates('2025-11-02T03:00Z')).toEqual([
      '2025-11-02T05:30:00.000Z',
      '2025-11-02T06:30:00.000Z',
      '2025-11-03T06:30:00.000Z',
    ]);
    expect(dates('2025-11-02T05:40Z')[0]).toBe('2025-11-02T06:30:00.000Z');
  });

  it('单值带步长和逗号列表仍然只匹配原来的分钟', () => {
    const dates = previewSchedule(
      '5/2,30 9 * * *',
      'UTC',
      new Date('2025-01-03T09:00Z'),
    );
    expect(dates[1].at).toBe('2025-01-03T09:30:00.000Z');
    for (const expr of ['H 9 * * *', '*/0 9 * * *', '5/0 9 * * *']) {
      expect(() => parseCronExpression(expr, 'UTC')).toThrow(
        BadRequestException,
      );
    }
    expect(() => parseCronExpression('0 9 * * *', 'No/Zone')).toThrow(
      BadRequestException,
    );
  });

  it('keeps the legacy five-field contract and reports invalid expressions', () => {
    expect(() => parseCronExpression('0 9 * * * *', 'UTC')).toThrow(
      BadRequestException,
    );
    expect(() => parseCronExpression('0 9 * * 8', 'UTC')).toThrow(
      BadRequestException,
    );
  });
});
