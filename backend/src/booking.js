import * as repo from './repository.js';
import { transaction, readSnapshot } from './db.js';
import { fail } from './errors.js';
import { slotTimes, slots, TIMEZONE } from './time.js';
import { checkDate, pagination } from './rules.js';
import { promoteNext } from './waitlist.js';
import { endWaitlists } from './waitlist-repository.js';
import { notifyMany } from './notification-repository.js';
export async function endApplications(client, affected, reason, now) {
  const reservations = await repo.endReservations(client, affected.reservations.map(row => row.id), reason, now);
  const waitlists = await endWaitlists(client, affected.waitlists.map(row => row.id), reason, now);
  const message = reason === 'ROOM_CLOSED' ? '房间临时封闭，该申请已取消' : '每周开放规律已调整，该申请已取消';
  await notifyMany(client, [
    ...reservations.map(row => ({ userId: row.user_id, type: 'RESERVATION_CANCELLED', message, reservationId: row.id })),
    ...waitlists.map(row => ({ userId: row.user_id, type: 'WAITLIST_ENDED', message, waitlistId: row.id }))
  ], now);
  return { cancelledReservationCount: reservations.length, endedWaitlistCount: waitlists.length, notificationCount: reservations.length + waitlists.length };
}
function ownReservation(row, userId) {
  if (!row) fail(404, 'NOT_FOUND', '请刷新列表后选择有效记录');
  if (row.user_id !== userId) fail(403, 'FORBIDDEN', '请使用本人申请的操作入口');
}
function editable(row, now) {
  if (row.status !== 'confirmed') fail(409, 'RESERVATION_STATE_CONFLICT', '请查看当前预约状态');
  if (now >= row.starts_at) fail(409, 'SLOT_STARTED', '该节次已开始，请查看预约记录');
}
export function createBookingService(pool, { clock = () => new Date(), onAttempt } = {}) {
  const write = (metrics, work) => transaction(pool, work, { clock, metrics, onAttempt });
  return {
    async create(userId, input, metrics) {
      return write(metrics, async (client, now) => {
        checkDate(input.date, now);
        const room = await repo.findRoom(client, input.roomId);
        if (!room) fail(404, 'NOT_FOUND', '请刷新列表后选择有效房间');
        const times = slotTimes(input.date, input.slotIndex);
        if (now >= times.startsAt) fail(409, 'SLOT_STARTED', '该节次已开始，请选择其他节次');
        if (!(await repo.isOpen(client, room.id, input.date, input.slotIndex)).open) fail(409, 'ROOM_CLOSED', '请选择开放节次');
        if (input.attendees > room.capacity) fail(400, 'VALIDATION_ERROR', '请按房间容量填写人数');
        const existing = await repo.slotReservations(client, userId, room.id, input.date, input.slotIndex);
        if (existing.some(row => row.room_id === room.id && row.user_id === userId)) fail(409, 'ALREADY_RESERVED', '请查看已有预约');
        if (existing.some(row => row.user_id === userId)) fail(409, 'USER_TIME_CONFLICT', '请先处理本人同时段的预约');
        if (existing.some(row => row.room_id === room.id)) fail(409, 'SLOT_TAKEN', '该时段已被预约，可以加入候补');
        if (await repo.futureCount(client, userId, now) >= 3) fail(409, 'USER_QUOTA_REACHED', '未来有效预约已达到3个');
        const reservation = await repo.insertReservation(client, userId, input, times, now);
        const cancelledWaitlistIds = await repo.clearOtherWaitlists(client, userId, input.date, input.slotIndex, reservation.id, now);
        return { reservation: repo.reservationDto(reservation, userId, now), cancelledWaitlistIds };
      });
    },
    async update(userId, id, input, metrics) {
      return write(metrics, async (client, now) => {
        const row = await repo.findReservation(client, id);
        ownReservation(row, userId); editable(row, now);
        const room = await repo.findRoom(client, row.room_id);
        if ((input.attendees ?? row.attendees) > room.capacity) fail(400, 'VALIDATION_ERROR', '请按房间容量填写人数');
        return repo.reservationDto(await repo.updateReservation(client, id, input, now), userId, now);
      });
    },
    async cancel(userId, id, metrics) {
      return write(metrics, async (client, now) => {
        const row = await repo.findReservation(client, id);
        ownReservation(row, userId);
        if (row.status === 'cancelled') return { reservation: repo.reservationDto(row, userId, now), promotionPerformed: false };
        editable(row, now);
        const cancelled = await repo.cancelReservation(client, id, now);
        const promotionPerformed = await promoteNext(client, row, now);
        return { reservation: repo.reservationDto(cancelled, userId, now), promotionPerformed };
      });
    },
    async schedule(userId, query) {
      const now = clock(); checkDate(query.date, now);
      return readSnapshot(pool, async client => {
        const page = await repo.listRooms(client, pagination(query));
        const data = await repo.scheduleData(client, userId, query.date, page.items.map(room => room.id), now);
        return { ...page, date: query.date, timezone: TIMEZONE, items: page.items.map(room => ({ room,
          cells: slots.map(slot => {
            const times = slotTimes(query.date, slot.slotIndex);
            const matches = row => row.room_id === room.id && row.slot_index === slot.slotIndex;
            const closure = data.closures.find(matches);
            const open = data.openings.some(matches) && !closure;
            const occupied = data.reservations.find(matches);
            const own = data.reservations.find(row => row.user_id === userId && row.slot_index === slot.slotIndex);
            const waiting = data.waitlists.filter(matches);
            const myWaiting = waiting.find(row => row.user_id === userId);
            const elapsed = now >= times.startsAt;
            const reserveBlockCode = elapsed ? 'SLOT_STARTED' : !open ? 'ROOM_CLOSED' : own?.room_id === room.id ? 'ALREADY_RESERVED' : own ? 'USER_TIME_CONFLICT' : occupied ? 'SLOT_TAKEN' : data.futureCount >= 3 ? 'USER_QUOTA_REACHED' : null;
            const waitlistBlockCode = elapsed ? 'SLOT_STARTED' : !open ? 'ROOM_CLOSED' : now >= times.waitlistClosesAt ? 'WAITLIST_CLOSED' : own?.room_id === room.id ? 'ALREADY_RESERVED' : own ? 'USER_TIME_CONFLICT' : myWaiting ? 'ALREADY_WAITLISTED' : !occupied ? 'SLOT_AVAILABLE' : data.waitingCount >= 5 ? 'WAITLIST_QUOTA_REACHED' : null;
            return { slotIndex: slot.slotIndex, startsAt: times.startsAt.toISOString(), endsAt: times.endsAt.toISOString(), waitlistClosesAt: times.waitlistClosesAt.toISOString(),
              state: elapsed ? 'elapsed' : !open ? 'closed' : occupied ? 'occupied' : 'available',
              closedReason: open ? null : closure?.reason ?? '该节次按每周规律关闭', waitlistCount: waiting.length,
              myReservationId: own?.room_id === room.id ? own.id : null, myWaitlistId: myWaiting?.id ?? null,
              canReserve: reserveBlockCode === null, reserveBlockCode, canJoinWaitlist: waitlistBlockCode === null, waitlistBlockCode };
          }) })) };
      });
    },
    async list(userId, query) {
      const now = clock();
      return readSnapshot(pool, client => repo.listReservations(client, userId, { ...pagination(query), scope: query.scope ?? 'upcoming' }, now));
    }
  };
}
