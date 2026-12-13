import * as repo from './repository.js';
import * as waitRepo from './waitlist-repository.js';
import * as notificationRepo from './notification-repository.js';
import { transaction, readSnapshot } from './db.js';
import { pagination } from './rules.js';
import { fail } from './errors.js';
export function createPersonalService(pool, { clock = () => new Date(), onAttempt } = {}) {
  return {
    async state(userId) {
      const now = clock();
      return readSnapshot(pool, async client => ({
        reservations: (await repo.upcomingReservations(client, userId, now)).map(row => repo.reservationDto(row, userId, now)),
        waitlists: await waitRepo.activeWaitlists(client, userId, now),
        notifications: (await notificationRepo.listNotifications(client, userId, { page: 1, pageSize: 20 })).items,
        unreadNotificationCount: await notificationRepo.unreadCount(client, userId),
        futureReservationCount: await repo.futureCount(client, userId, now),
        activeWaitlistCount: await waitRepo.activeCount(client, userId, now)
      }));
    },
    async notifications(userId, query) {
      return readSnapshot(pool, client => notificationRepo.listNotifications(client, userId,
        { ...pagination(query), unreadOnly: query.unreadOnly === true || query.unreadOnly === 'true' }));
    },
    async markRead(userId, id, metrics) {
      return transaction(pool, async (client, now) => {
        const row = await notificationRepo.findNotification(client, id);
        if (!row) fail(404, 'NOT_FOUND', '请刷新列表后选择有效通知');
        if (row.user_id !== userId) fail(403, 'FORBIDDEN', '请使用本人通知的操作入口');
        return notificationRepo.notificationDto(row.read_at ? row : await notificationRepo.markRead(client, id, now));
      }, { clock, metrics, onAttempt });
    }
  };
}
