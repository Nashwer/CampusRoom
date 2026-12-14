export class BusinessError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
export function fail(status, code, message) { throw new BusinessError(status, code, message); }
const uniqueCodes = {
  users_username_key: ['USERNAME_TAKEN', '请更换账号名称'],
  reservations_room_slot_confirmed: ['SLOT_TAKEN', '该时段已被预约，可以加入候补'],
  reservations_user_slot_confirmed: ['USER_TIME_CONFLICT', '请先处理本人同时段的预约'],
  waitlists_user_room_slot_waiting: ['ALREADY_WAITLISTED', '请查看已有候补记录']
};
export function mapDatabaseError(error) {
  if (error.code === '23505' && uniqueCodes[error.constraint]) {
    return new BusinessError(409, ...uniqueCodes[error.constraint]);
  }
  return error;
}
