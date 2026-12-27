import { BadRequestException } from '@nestjs/common';
import { CronExpressionParser } from 'cron-parser';
import { DateTime } from 'luxon';

export function parseCronExpression(
  expression: string,
  zoneId: string,
  currentDate = new Date(),
) {
  const fields = expression.trim().split(/\s+/);
  if (
    fields.length !== 5 ||
    fields.some((field) => !/^[0-9*/,-]+$/.test(field))
  ) {
    throw new BadRequestException({
      code: 'INVALID_CRON_EXPRESSION',
      message: 'Cron 表达式必须是 5 段：分 时 日 月 周',
    });
  }
  if (!DateTime.fromJSDate(currentDate, { zone: zoneId }).isValid) {
    throw new BadRequestException({
      code: 'INVALID_TIME_ZONE',
      message: '无效的时区',
    });
  }
  // 旧版五段规则中，单值带正步长仍只匹配该值，不能扩大已有触发计划。
  const compatible = fields.map((field) =>
    field.replace(/(^|,)(\d+)\/0*[1-9]\d*(?=,|$)/g, '$1$2'),
  );
  try {
    return CronExpressionParser.parse(compatible.join(' '), {
      currentDate,
      tz: zoneId,
    });
  } catch {
    throw new BadRequestException({
      code: 'INVALID_CRON_EXPRESSION',
      message: 'Cron 表达式不合法，请检查字段范围和步长',
    });
  }
}

/** 原调度按绝对分钟受理，回拨后的两个同名时刻都要匹配。 */
export function cronMatches(expression: string, date: Date, zoneId: string) {
  const schedule = parseCronExpression(expression, zoneId, date);
  const local = DateTime.fromJSDate(date, { zone: zoneId }).startOf('minute');
  return schedule.includesDate(local.getPossibleOffsets()[0].toJSDate());
}

export function previewSchedule(
  expression: string,
  zoneId: string,
  currentDate = new Date(),
) {
  const local = DateTime.fromJSDate(currentDate, { zone: zoneId });
  const offsets = local.getPossibleOffsets();
  // 回拨期间，本小时已出现过的时间可能还会再出现一次。
  const start =
    offsets.length > 1
      ? offsets[0].startOf('hour').minus(1).toJSDate()
      : currentDate;
  const cursor = parseCronExpression(expression, zoneId, start);
  const upcoming = new Map<number, DateTime>();
  try {
    // 按表达式跳到下一次，跳过夏令时缺失时刻。按绝对时间取最近三次，兼容重复小时。
    for (let future = 0; future < 3;) {
      const candidate = cursor.next();
      if (!cursor.includesDate(candidate)) continue;
      const instant = DateTime.fromJSDate(candidate.toDate(), {
        zone: zoneId,
      }).setLocale('zh-CN');
      for (const occurrence of instant.getPossibleOffsets()) {
        if (occurrence.toMillis() > currentDate.getTime()) {
          upcoming.set(occurrence.toMillis(), occurrence);
        }
      }
      if (candidate.getTime() > currentDate.getTime()) future++;
    }
  } catch {
    throw new BadRequestException({
      code: 'INVALID_SCHEDULE_PREVIEW',
      message: '无法计算后续触发时间，请检查表达式和时区',
    });
  }
  return [...upcoming.values()]
    .sort((a, b) => a.toMillis() - b.toMillis())
    .slice(0, 3)
    .map((time) => ({
      at: time.toJSDate().toISOString(),
      localDateTime: time.toFormat(
        time.getPossibleOffsets().length > 1
          ? 'yyyy/MM/dd HH:mm ZZ'
          : 'yyyy/MM/dd HH:mm',
      ),
      weekday: time.toFormat('cccc'),
    }));
}
