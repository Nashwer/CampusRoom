import * as repo from './repository.js';
import * as adminRepo from './admin-repository.js';
import { waitlistDto } from './waitlist-repository.js';
import { endApplications } from './booking.js';
import { transaction, readSnapshot } from './db.js';
import { BusinessError, fail } from './errors.js';
import { checkDate, pagination } from './rules.js';
import { slotTimes, weekday } from './time.js';
import { createPreviewTokens, fingerprint, stalePreview } from './preview-token.js';

function normalizeChange(change) {
  if (change.kind === 'weekly') {
    if (new Set(change.days.map(day => day.weekday)).size !== 7) fail(400, 'VALIDATION_ERROR', '请提供完整且各出现一次的七日规律');
    return { kind: 'weekly', days: change.days.map(day => ({ weekday: day.weekday, slotIndexes: [...day.slotIndexes].sort((a,b) => a-b) })).sort((a,b) => a.weekday-b.weekday) };
  }
  if (change.kind === 'closure_create') {
    if (!change.reason.trim()) fail(400, 'VALIDATION_ERROR', '请填写临时封闭原因');
    return { kind: 'closure_create', date: change.date, slotIndexes: [...change.slotIndexes].sort((a,b) => a-b), reason: change.reason };
  }
  return { kind: 'closure_delete', closureId: change.closureId };
}
async function requireRoom(client, roomId) {
  const room = await repo.findRoom(client, roomId);
  if (!room) fail(404, 'NOT_FOUND', '请刷新列表后选择有效房间');
  return room;
}
function roomHash(room) { return fingerprint([room.name, room.location, room.capacity, room.description]); }
async function planChange(client, roomId, change, now) {
  if (change.kind === 'closure_delete') {
    const closure = await adminRepo.findClosure(client, roomId, change.closureId);
    if (!closure) fail(404, 'NOT_FOUND', '请刷新列表后选择有效封闭记录');
    if (closure.released_at) fail(409, 'CLOSURE_CONFLICT', '该封闭已解除，请刷新列表');
    return { reservations: [], waitlists: [] };
  }
  if (change.kind === 'closure_create') {
    checkDate(change.date, now);
    if (change.slotIndexes.some(slot => slotTimes(change.date, slot).startsAt <= now)) fail(409, 'SLOT_STARTED', '请选择尚未开始的节次');
    if (await adminRepo.hasClosureConflict(client, roomId, change)) fail(409, 'CLOSURE_CONFLICT', '选定节次已存在临时封闭');
  }
  const future = await adminRepo.futureApplications(client, roomId, now);
  const affected = row => change.kind === 'weekly' ? !change.days[weekday(row.date)-1].slotIndexes.includes(row.slot_index)
    : row.date === change.date && change.slotIndexes.includes(row.slot_index);
  return { reservations: future.reservations.filter(affected), waitlists: future.waitlists.filter(affected) };
}
function impact(affected, now) {
  const reservations = affected.reservations.map(row => repo.reservationDto(row, null, now));
  const waitlists = affected.waitlists.map(row => waitlistDto(row, null, now));
  return { reservations, waitlists, hash: fingerprint([
    reservations.map((dto,i) => [dto, affected.reservations[i].update_version]),
    waitlists.map((dto,i) => [dto, affected.waitlists[i].update_version])]) };
}
export function createAdminService(pool, { secret, clock = () => new Date(), onAttempt } = {}) {
  const tokens = createPreviewTokens(secret);
  const write = (metrics, work) => transaction(pool, work, { clock, metrics, onAttempt });
  return {
    async list(query) { return readSnapshot(pool, client => repo.listRooms(client, pagination(query))); },
    async create(input, metrics) {
      if (!input.name.trim() || !input.location.trim()) fail(400, 'VALIDATION_ERROR', '请填写房间名称及位置');
      return write(metrics, async client => repo.roomDto(await adminRepo.createRoom(client, input)));
    },
    async update(roomId, input, metrics) {
      if (input.name !== undefined && !input.name.trim() || input.location !== undefined && !input.location.trim()) fail(400, 'VALIDATION_ERROR', '请填写房间名称及位置');
      return write(metrics, async (client, now) => {
        const room = await requireRoom(client, roomId);
        if (input.capacity !== undefined && input.capacity < room.capacity && await adminRepo.hasCapacityConflict(client, roomId, input.capacity, now)) {
          fail(409, 'ROOM_CAPACITY_CONFLICT', '未来申请人数超出新容量，请先处理相关申请');
        }
        return repo.roomDto(await adminRepo.updateRoom(client, roomId, input));
      });
    },
    async remove(roomId, metrics) {
      try {
        return await write(metrics, async client => {
          await requireRoom(client, roomId);
          if (await adminRepo.hasHistory(client, roomId)) fail(409, 'ROOM_HAS_HISTORY', '该房间关联申请或封闭历史，请通过开放规律管理');
          await adminRepo.deleteRoom(client, roomId);
        });
      } catch (error) {
        if (error.code === '23503' && ['reservations_room_id_fkey','waitlist_entries_room_id_fkey','closures_room_id_fkey'].includes(error.constraint)) {
          if (metrics) metrics.outcome = 'business_conflict';
          fail(409, 'ROOM_HAS_HISTORY', '该房间已关联业务记录，请刷新列表');
        }
        throw error;
      }
    },
    async weekly(roomId) {
      return readSnapshot(pool, async client => {
        const room = await requireRoom(client, roomId);
        return { roomId, availabilityRevision: room.availability_revision, days: await adminRepo.weeklyOpenings(client, roomId) };
      });
    },
    async closures(roomId, query) {
      return readSnapshot(pool, async client => {
        await requireRoom(client, roomId);
        return adminRepo.listClosures(client, roomId, pagination(query));
      });
    },
    async preview(adminId, roomId, input) {
      const change = normalizeChange(input), now = clock();
      return readSnapshot(pool, async client => {
        const room = await requireRoom(client, roomId), affected = await planChange(client, roomId, change, now);
        const representation = impact(affected, now);
        const issued = tokens.issue({ adminId, roomId, changeHash: fingerprint(change), revision: room.availability_revision,
          roomHash: roomHash(room), impactHash: representation.hash }, now);
        return { roomId, availabilityRevision: room.availability_revision, previewToken: issued.token, expiresAt: issued.expiresAt,
          affectedReservations: representation.reservations, affectedWaitlists: representation.waitlists };
      });
    },
    async commit(adminId, roomId, input, metrics) {
      const change = normalizeChange(input.change);
      return write(metrics, async (client, now) => {
        const payload = tokens.verify(input.previewToken, { adminId, roomId, changeHash: fingerprint(change) }, now);
        const room = await requireRoom(client, roomId);
        if (payload.revision !== room.availability_revision || payload.roomHash !== roomHash(room)) stalePreview();
        let affected;
        try { affected = await planChange(client, roomId, change, now); }
        catch (error) { if (error instanceof BusinessError) stalePreview(); throw error; }
        if (payload.impactHash !== impact(affected, now).hash) stalePreview();
        let closureId = null;
        if (change.kind === 'weekly') await adminRepo.replaceWeeklyOpenings(client, roomId, change.days);
        else if (change.kind === 'closure_create') closureId = await adminRepo.createClosure(client, roomId, adminId, change, now);
        else { closureId = change.closureId; await adminRepo.releaseClosure(client, closureId, now); }
        const counts = await endApplications(client, affected, change.kind === 'weekly' ? 'WEEKLY_RULE_CHANGED' : 'ROOM_CLOSED', now);
        const availabilityRevision = await adminRepo.incrementRevision(client, roomId);
        return { roomId, availabilityRevision, closureId, ...counts };
      });
    }
  };
}
