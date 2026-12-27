import { BadRequestException } from '@nestjs/common';
import { CronExpressionParser } from 'cron-parser';

export interface ScheduleOccurrence {
  at: string;
  localDateTime: string;
  weekday: string;
}

/** 使用与调度器相同的 cron-parser 和时区规则推算触发时间。 */
export function parseCronExpression(
  expression: string,
  zoneId: string,
  currentDate = new Date(),
) {
  const normalized = expression.trim();
  const fields = normalized.split(/\s+/);
  if (
    fields.length !== 5 ||
    fields.some((field) => !/^[0-9*/,-]+$/.test(field))
  ) {
    throw new BadRequestException({
      code: 'INVALID_CRON_EXPRESSION',
      message: 'Cron 表达式必须是 5 段：分 时 日 月 周',
    });
  }
  try {
    // 旧解析器把单值步长 (如 5/2) 当作单值，也将 */n 视为受限字段。
    // 显式展开 day 字段后交给 cron-parser，保留原来的 OR 语义。
    const compatibleFields = fields.map((field, index) => {
      if (index === 2 || index === 4) {
        const [range, step] = field.split('/');
        if (range === '*' && step) {
          const [min, max] = index === 2 ? [1, 31] : [0, 7];
          return `${min}-${max}/${step}`;
        }
      }
      const [range, step] = field.split('/');
      if (step && !range.includes('-') && range !== '*') return range;
      return field;
    });
    return CronExpressionParser.parse(compatibleFields.join(' '), {
      currentDate,
      tz: zoneId,
    });
  } catch (error) {
    if (error instanceof BadRequestException) throw error;
    const message = error instanceof Error ? error.message : 'Cron 表达式不合法';
    throw new BadRequestException({
      code: 'INVALID_CRON_EXPRESSION',
      message,
    });
  }
}

export function previewSchedule(
  expression: string,
  zoneId: string,
  currentDate = new Date(),
): ScheduleOccurrence[] {
  try {
    const localFormatter = new Intl.DateTimeFormat('zh-CN', {
      timeZone: zoneId,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    const weekdayFormatter = new Intl.DateTimeFormat('zh-CN', {
      timeZone: zoneId,
      weekday: 'long',
    });
    const cursor = parseCronExpression(expression, zoneId, currentDate);
    const occurrences: ScheduleOccurrence[] = [];
    // cron-parser lands a nonexistent DST wall time on the first valid hour;
    // the legacy minute scanner skipped it, so discard that shifted candidate.
    for (let checked = 0; checked < 1000 && occurrences.length < 3; checked += 1) {
      const occurrence = cursor.next().toDate();
      if (!matchesWallClockFields(cursor.fields, occurrence, zoneId)) continue;
      occurrences.push({
        at: occurrence.toISOString(),
        localDateTime: localFormatter.format(occurrence),
        weekday: weekdayFormatter.format(occurrence),
      });
    }
    return occurrences;
  } catch (error) {
    if (error instanceof BadRequestException) throw error;
    throw new BadRequestException({
      code: 'INVALID_SCHEDULE_PREVIEW',
      message: '无法计算后续触发时间，请检查表达式和时区',
    });
  }
}

/** scheduler 每分钟调用一次；取当前时区分钟之后的首次 occurrence 与本分钟比对。 */
export function cronMatches(expression: string, date: Date, zoneId: string): boolean {
  const minute = Math.floor(date.getTime() / 60_000) * 60_000;
  try {
    const schedule = parseCronExpression(expression, zoneId, new Date(minute - 1));
    const next = schedule.next();
    return (
      next.getTime() === minute &&
      matchesWallClockFields(schedule.fields, next.toDate(), zoneId)
    );
  } catch {
    return false;
  }
}

function matchesWallClockFields(
  fields: ReturnType<typeof parseCronExpression>['fields'],
  date: Date,
  zoneId: string,
): boolean {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: zoneId,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, part.value]),
  );
  return (
    fields.hour.values.includes(Number(parts.hour)) &&
    fields.minute.values.includes(Number(parts.minute))
  );
}
