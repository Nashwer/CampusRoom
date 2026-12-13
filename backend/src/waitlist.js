import * as repo from './repository.js';
import * as waitRepo from './waitlist-repository.js';
import { notify } from './notification-repository.js';
import { transaction, readSnapshot } from './db.js';
import { fail } from './errors.js';
import { slotTimes } from './time.js';
import { checkDate, pagination } from './rules.js';

const endMessages = { ROOM_CLOSED: '房间在该节次已关闭', USER_QUOTA_REACHED: '未来有效预约已达到3个',
  USER_TIME_CONFLICT: '您已取得同时段预约', CAPACITY_CHANGED: '申请人数超出房间容量' };

export async function promoteNext(client, original, now) {
  const times = slotTimes(original.date, original.slot_index);
  if (now >= times.waitlistClosesAt) return false;
  const room = await repo.findRoom(client, original.room_id);
  const opening = await repo.isOpen(client, room.id, original.date, original.slot_index);
  for (;;) {
    const candidate = await waitRepo.nextWaiting(client, room.id, original.date, original.slot_index);
    if (!candidate) return false;
    let reason = null;
    if (!opening.open) reason = 'ROOM_CLOSED';
    else if (await repo.futureCount(client, candidate.user_id, now) >= 3) reason = 'USER_QUOTA_REACHED';
    else if ((await repo.slotReservations(client, candidate.user_id, room.id, original.date, original.slot_index)).some(row => row.user_id === candidate.user_id)) reason = 'USER_TIME_CONFLICT';
    else if (candidate.attendees > room.capacity) reason = 'CAPACITY_CHANGED';
    if (reason) {
      await waitRepo.setWaitlistState(client, candidate.id, 'ineligible', reason, now);
      await notify(client, { userId: candidate.user_id, type: 'WAITLIST_ENDED', waitlistId: candidate.id,
        message: `该候补已结束，${endMessages[reason]}` }, now);
      continue;
    }
    const reservation = await repo.insertReservation(client, candidate.user_id, { roomId: room.id, date: candidate.date,
      slotIndex: candidate.slot_index, purpose: candidate.purpose, attendees: candidate.attendees }, times, now);
    await waitRepo.setWaitlistState(client, candidate.id, 'promoted', null, now, reservation.id);
    await repo.clearOtherWaitlists(client, candidate.user_id, candidate.date, candidate.slot_index, reservation.id, now);
    await notify(client, { userId: candidate.user_id, type: 'WAITLIST_PROMOTED', reservationId: reservation.id,
      waitlistId: candidate.id, message: `您已递补取得${room.name}的预约，请查看预约详情` }, now);
    return true;
  }
}

export function createWaitlistService(pool, { clock = () => new Date(), onAttempt } = {}) {
  const write = (metrics, work) => transaction(pool, work, { clock, metrics, onAttempt });
  return {
    async join(userId, input, metrics) {
      return transaction(pool, async (client, now) => {
        checkDate(input.date, now);
        const room = await repo.findRoom(client, input.roomId);
        if (!room) fail(404, 'NOT_FOUND', '请刷新列表后选择有效房间');
        const times = slotTimes(input.date, input.slotIndex);
        if (now >= times.startsAt) fail(409, 'SLOT_STARTED', '该节次已开始，请选择其他节次');
        if (!(await repo.isOpen(client, room.id, input.date, input.slotIndex)).open) fail(409, 'ROOM_CLOSED', '请选择开放节次');
        if (now >= times.waitlistClosesAt) fail(409, 'WAITLIST_CLOSED', '该节次的候补已截止');
        if (input.attendees > room.capacity) fail(400, 'VALIDATION_ERROR', '请按房间容量填写人数');
        const existing = await repo.slotReservations(client, userId, room.id, input.date, input.slotIndex);
        if (existing.some(row => row.user_id === userId)) fail(409, existing.some(row => row.user_id === userId && row.room_id === room.id) ? 'ALREADY_RESERVED' : 'USER_TIME_CONFLICT', '请先处理本人同时段的预约');
        if (!existing.some(row => row.room_id === room.id)) fail(409, 'SLOT_AVAILABLE', '该时段已有空位，请直接预约');
        if (await waitRepo.existingWaitlist(client, userId, room.id, input.date, input.slotIndex)) fail(409, 'ALREADY_WAITLISTED', '请查看已有候补记录');
        if (await waitRepo.activeCount(client, userId, now) >= 5) fail(409, 'WAITLIST_QUOTA_REACHED', '有效候补已达到5个');
        return waitRepo.waitlistDto(await waitRepo.insertWaitlist(client, userId, input, now), userId, now);
      }, { clock, metrics, onAttempt, coordinationKeys: [
        `waitlist:user:${userId}`, `waitlist:slot:${input.roomId.toLowerCase()}:${input.date}:${input.slotIndex}`
      ] });
    },
    async leave(userId, id, metrics) {
      return write(metrics, async (client, now) => {
        let row = await waitRepo.findWaitlist(client, id);
        if (!row) fail(404, 'NOT_FOUND', '请刷新列表后选择有效记录');
        if (row.user_id !== userId) fail(403, 'FORBIDDEN', '请使用本人申请的操作入口');
        if (row.status === 'waiting') {
          const expired = now >= slotTimes(row.date, row.slot_index).waitlistClosesAt;
          row = await waitRepo.setWaitlistState(client, id, expired ? 'expired' : 'cancelled', expired ? 'WAITLIST_CLOSED' : 'USER_CANCELLED', now);
        }
        return waitRepo.waitlistDto(row, userId, now);
      });
    },
    async list(userId, query) {
      const now = clock();
      return readSnapshot(pool, client => waitRepo.listWaitlists(client, userId, { ...pagination(query), scope: query.scope ?? 'active' }, now));
    }
  };
}
