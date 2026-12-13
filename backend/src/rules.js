import { fail } from './errors.js';
import { localDate, dateOffset, validDate } from './time.js';
export function checkDate(date, now) {
  const today = localDate(now);
  if (!validDate(date) || date < today || date > dateOffset(today, 6)) fail(400, 'VALIDATION_ERROR', '请选择预约窗口内的有效日期');
}
export function pagination(query) {
  const page = Number(query.page ?? 1), pageSize = Number(query.pageSize ?? 20);
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger((page - 1) * pageSize) || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 50) {
    fail(400, 'VALIDATION_ERROR', '请检查分页参数');
  }
  return { page, pageSize, minCapacity: query.minCapacity === undefined ? undefined : Number(query.minCapacity) };
}
