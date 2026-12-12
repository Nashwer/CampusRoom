// Vite 本地交互样例。仅在 npm run demo 运行，重启即重置。
import { randomUUID as id, createHash, scryptSync } from 'node:crypto'
const hash = (value) => createHash('sha256').update(value).digest('hex')
const date = (ms) => new Date(ms + 28800000).toISOString().slice(0, 10)
const weekday = (d) => new Date(d + 'T00:00Z').getUTCDay() || 7
const slots = Array.from({ length: 6 }, (_, i) => ({
  slotIndex: i + 1,
  startTime: String(8 + 2 * i).padStart(2, '0') + ':00',
  endTime: 10 + 2 * i + ':00',
}))
const weekly = () =>
  Array.from({ length: 7 }, (_, i) => ({ weekday: i + 1, slotIndexes: [1, 2, 3, 4, 5, 6] }))
function fail(message, code = 'VALIDATION_ERROR', status = 409) {
  throw Object.assign(new Error(message), { code, status })
}
const sameTime = (a, b) => a.date === b.date && a.slotIndex === b.slotIndex
const same = (a, b) => a.roomId === b.roomId && sameTime(a, b)
const config = {
  slots,
  timezone: 'Asia/Shanghai',
  bookingWindowDays: 7,
  maxFutureReservations: 3,
  maxActiveWaitlists: 5,
  waitlistCutoffMinutes: 30,
  pollIntervalSeconds: 3,
}

export default function fixtures() {
  const offset = Date.parse(date(Date.now()) + 'T07:30:00+08:00') - Date.now()
  const now = () => Date.now() + offset
  const stamp = () => new Date(now()).toISOString()
  const users = [],
    sessions = new Map(),
    previews = new Map()
  function addUser(username, displayName, password, role = 'user') {
    const user = { id: id(), username, displayName, role }
    users.push({ user, digest: scryptSync(password, user.id, 32) })
    return user
  }
  for (const suffix of ['a', 'b', 'c', 'admin'])
    addUser(
      suffix === 'admin' ? suffix : 'student_' + suffix,
      suffix === 'admin' ? '管理员' : '同学 ' + suffix.toUpperCase(),
      'DemoOnly-Password-2026',
      suffix === 'admin' ? 'admin' : 'user',
    )
  const rooms = ['明远 201', '明远 202', '知行 301', '知行 302', '思源 401', '思源 402'].map(
    (name, i) => ({
      id: id(),
      name,
      capacity: [4, 6, 8, 6, 10, 12][i],
      location: ['图书馆二层', '图书馆三层', '学习中心四层'][i >> 1],
      description: i % 2 ? '投影仪、白板、圆桌' : '显示屏、白板、独立电源',
    }),
  )
  const rules = new Map(rooms.map((r) => [r.id, weekly()]))
  const closures = [],
    reservations = [],
    waitlists = [],
    notices = []
  function times(r) {
    const slot = slots[r.slotIndex - 1]
    const startsAt = r.date + 'T' + slot.startTime + ':00+08:00'
    return {
      startsAt,
      endsAt: r.date + 'T' + slot.endTime + ':00+08:00',
      waitlistClosesAt: new Date(Date.parse(startsAt) - 1800000).toISOString(),
    }
  }
  for (let i = 0; i < 7; i++) {
    const d = date(now() + 86400000 * i)
    rooms.forEach((room, k) => {
      for (let j = 1; j <= 6; j++) {
        if ((k * 3 + j + i) % 5 === 0 || (j + k + i) % 7 === 0) {
          const input = { date: d, slotIndex: j, roomId: room.id }
          const { startsAt, endsAt } = times(input)
          reservations.push({
            ...input,
            startsAt,
            endsAt,
            id: id(),
            userId: id(),
            roomName: room.name,
            ownerDisplayName: '演示成员',
            attendees: 3,
            purpose: '课题研讨',
            status: 'confirmed',
            createdAt: stamp(),
            updatedAt: stamp(),
          })
        }
      }
    })
  }
  rules.get(rooms[2].id).forEach((d) => (d.slotIndexes = [2, 3, 4, 5]))
  const active = (r) => r.status === 'confirmed' && Date.parse(r.endsAt) > now()
  const future = (r) => active(r) && Date.parse(r.startsAt) > now()
  const waiting = (r) => r.status === 'waiting' && Date.parse(r.waitlistClosesAt) > now()
  const queue = (r) => waitlists.filter((w) => same(w, r) && waiting(w))
  const resView = (r) => ({
    ...r,
    status: r.status === 'confirmed' && !active(r) ? 'completed' : r.status,
    canCancel: future(r),
    canEdit: future(r),
  })
  const waitView = (w) => ({
    ...w,
    status: w.status === 'waiting' && !waiting(w) ? 'expired' : w.status,
    position: waiting(w) ? queue(w).indexOf(w) + 1 : null,
    canLeave: waiting(w),
  })
  function cell(r, uid) {
    const t = times(r)
    const closed = closures.find(
      (c) =>
        c.status === 'active' &&
        c.roomId === r.roomId &&
        c.date === r.date &&
        c.slotIndexes.includes(r.slotIndex),
    )
    const open =
      rules
        .get(r.roomId)
        ?.find((d) => d.weekday === weekday(r.date))
        ?.slotIndexes.includes(r.slotIndex) && !closed
    const taken = reservations.find((v) => same(v, r) && active(v))
    const mine = taken?.userId === uid ? taken : null
    const line = queue(r),
      w = line.find((v) => v.userId === uid)
    const state =
      Date.parse(t.startsAt) <= now() ? 'elapsed' : !open ? 'closed' : taken ? 'occupied' : 'available'
    const blocked =
      state === 'elapsed'
        ? 'SLOT_STARTED'
        : !open
          ? 'ROOM_CLOSED'
          : mine
            ? 'ALREADY_RESERVED'
            : reservations.some((v) => v.userId === uid && sameTime(v, r) && active(v))
              ? 'USER_TIME_CONFLICT'
              : null
    const reserveBlockCode =
      blocked ||
      (taken
        ? 'SLOT_TAKEN'
        : reservations.filter((v) => v.userId === uid && future(v)).length >= 3
          ? 'USER_QUOTA_REACHED'
          : null)
    const waitlistBlockCode =
      blocked ||
      (!taken
        ? 'SLOT_AVAILABLE'
        : w
          ? 'ALREADY_WAITLISTED'
          : Date.parse(t.waitlistClosesAt) <= now()
            ? 'WAITLIST_CLOSED'
            : waitlists.filter((v) => v.userId === uid && waiting(v)).length >= 5
              ? 'WAITLIST_QUOTA_REACHED'
              : null)
    return {
      ...t,
      slotIndex: r.slotIndex,
      state,
      closedReason: closed?.reason || null,
      waitlistCount: line.length,
      myReservationId: mine?.id || null,
      myWaitlistId: w?.id || null,
      canReserve: !reserveBlockCode,
      canJoinWaitlist: !waitlistBlockCode,
      reserveBlockCode,
      waitlistBlockCode,
    }
  }
  function notify(r, type, message) {
    notices.unshift({
      userId: r.userId,
      id: id(),
      type,
      message: r.roomName + ' ' + r.date + ' 第 ' + r.slotIndex + ' 节，' + message,
      createdAt: stamp(),
      readAt: null,
      reservationId: r.promotedReservationId || null,
      waitlistId: r.waitlistClosesAt ? r.id : null,
    })
  }
  function reserve(base) {
    const {
      userId,
      ownerDisplayName,
      roomId,
      roomName,
      date,
      slotIndex,
      purpose,
      attendees,
      startsAt,
      endsAt,
    } = base
    const reservation = {
      userId,
      ownerDisplayName,
      roomId,
      roomName,
      date,
      slotIndex,
      purpose,
      attendees,
      startsAt,
      endsAt,
      id: id(),
      status: 'confirmed',
      cancellationReason: null,
      createdAt: stamp(),
      updatedAt: stamp(),
    }
    reservations.push(reservation)
    const cancelledWaitlistIds = []
    for (const w of waitlists.filter(
      (v) => waiting(v) && v.userId === userId && sameTime(v, base) && v !== base,
    )) {
      w.status = 'cancelled'
      w.reason = 'OTHER_ROOM_RESERVED'
      cancelledWaitlistIds.push(w.id)
      notify(w, 'WAITLIST_ENDED', '已预约同时段其他房间，候补结束')
    }
    return { reservation: resView(reservation), cancelledWaitlistIds }
  }
  function promote(r) {
    for (const w of queue(r)) {
      const check = cell(w, w.userId)
      if (!check.canReserve) {
        w.status = 'ineligible'
        w.reason = check.reserveBlockCode
        notify(w, 'WAITLIST_ENDED', '当前不符合预约条件，候补结束')
        continue
      }
      w.status = 'promoted'
      w.promotedReservationId = reserve(w).reservation.id
      notify(w, 'WAITLIST_PROMOTED', '已递补成功，请按时使用')
      return true
    }
    return false
  }
  function handle(path, q, method, body, user) {
    const uid = user.id,
      own = (r) => r.userId === uid
    const page = (items) => {
      const page = Number(q.page || 1),
        pageSize = Number(q.pageSize || 20)
      return {
        page,
        pageSize,
        total: items.length,
        items: items.slice((page - 1) * pageSize, page * pageSize),
      }
    }
    const [group, key, roomId, op, preview] = path.slice(1).split('/')
    const getRoom = (id) => rooms.find((r) => r.id === id) || fail('房间不存在', 'NOT_FOUND', 404)
    if (path === '/schedule') {
      const result = page(rooms.filter((r) => r.capacity >= Number(q.minCapacity || 1)))
      return {
        ...result,
        date: q.date,
        timezone: config.timezone,
        items: result.items.map((room) => ({
          room,
          cells: slots.map((s) => cell({ roomId: room.id, date: q.date, slotIndex: s.slotIndex }, uid)),
        })),
      }
    }
    if (group === 'rooms') return key ? getRoom(key) : page(rooms)
    const mine = reservations.filter(own),
      line = waitlists.filter(own),
      messages = notices.filter(own)
    if (path === '/me/state')
      return {
        reservations: mine.filter(active).map(resView),
        waitlists: line.filter(waiting).map(waitView),
        notifications: messages.slice(0, 20),
        futureReservationCount: mine.filter(future).length,
        activeWaitlistCount: line.filter(waiting).length,
        unreadNotificationCount: messages.filter((n) => !n.readAt).length,
      }
    if (path === '/me/reservations')
      return page(
        mine
          .filter((r) => active(r) !== (q.scope === 'history'))
          .reverse()
          .map(resView),
      )
    if (path === '/me/waitlists')
      return page(
        line
          .filter((r) => waiting(r) !== (q.scope === 'history'))
          .reverse()
          .map(waitView),
      )
    if (group === 'notifications') {
      if (!key) return page(messages.filter((n) => q.unreadOnly !== 'true' || !n.readAt))
      const n = messages.find((n) => n.id === key) || fail('通知不存在', 'NOT_FOUND', 404)
      n.readAt ||= stamp()
      return n
    }
    if (group === 'reservations' || group === 'waitlists') {
      const join = group === 'waitlists'
      if (!key) {
        const room = getRoom(body.roomId),
          check = cell(body, uid)
        if (body.attendees > room.capacity) fail('人数超过容量')
        if (join ? !check.canJoinWaitlist : !check.canReserve)
          fail(
            '当前时段无法申请，请刷新后重新选择',
            join ? check.waitlistBlockCode : check.reserveBlockCode,
          )
        const data = {
          ...body,
          ...times(body),
          roomName: room.name,
          userId: uid,
          ownerDisplayName: user.displayName,
        }
        if (!join) return reserve(data)
        const w = {
          ...data,
          id: id(),
          status: 'waiting',
          reason: null,
          promotedReservationId: null,
          createdAt: stamp(),
          updatedAt: stamp(),
        }
        waitlists.push(w)
        return waitView(w)
      }
      const r = (join ? line : mine).find((v) => v.id === key) || fail('申请不存在', 'NOT_FOUND', 404)
      if (join) {
        if (waiting(r)) {
          r.status = 'cancelled'
          r.reason = 'USER_CANCELLED'
        }
        return waitView(r)
      }
      if (!future(r)) fail('申请状态已改变', 'RESERVATION_STATE_CONFLICT')
      if (method === 'PATCH') {
        Object.assign(r, body, { updatedAt: stamp() })
        return resView(r)
      }
      r.status = 'cancelled'
      r.cancellationReason = 'USER_CANCELLED'
      return { reservation: resView(r), promotionPerformed: promote(r) }
    }
    if (group !== 'admin' || user.role !== 'admin') fail('需要管理员权限', 'FORBIDDEN', 403)
    if (!roomId) {
      if (method === 'GET') return page(rooms)
      const room = { ...body, id: id() }
      rooms.unshift(room)
      rules.set(
        room.id,
        weekly().map((d) => ({ ...d, slotIndexes: [] })),
      )
      return room
    }
    const room = getRoom(roomId),
      here = (r) => r.roomId === roomId
    if (method === 'PATCH') {
      if (
        [...reservations.filter(future), ...waitlists.filter(waiting)].some(
          (r) => here(r) && r.attendees > body.capacity,
        )
      )
        fail('当前申请人数超出新容量', 'ROOM_CAPACITY_CONFLICT')
      Object.assign(room, body)
      return room
    }
    if (method === 'DELETE') {
      if ([...reservations, ...waitlists, ...closures].some(here))
        fail('房间有关联历史，无法删除', 'ROOM_HAS_HISTORY')
      rooms.splice(rooms.indexOf(room), 1)
      rules.delete(roomId)
      return
    }
    if (op === 'weekly-openings') return { roomId, days: rules.get(roomId), availabilityRevision: 1 }
    if (op === 'closures') return page(closures.filter(here))
    const change = preview ? body : body.change
    const affected = (r) =>
      here(r) &&
      (change.kind === 'weekly'
        ? !change.days.find((d) => d.weekday === weekday(r.date)).slotIndexes.includes(r.slotIndex)
        : change.kind === 'closure_create' &&
          r.date === change.date &&
          change.slotIndexes.includes(r.slotIndex))
    const rs = reservations.filter((r) => future(r) && affected(r)),
      ws = waitlists.filter((w) => waiting(w) && affected(w))
    const fingerprint = hash(
      JSON.stringify([uid, roomId, change, rules.get(roomId), closures.filter(here), rs, ws]),
    )
    if (preview) {
      const previewToken = id(),
        expiresAt = new Date(now() + 600000).toISOString()
      previews.set(previewToken, { fingerprint, expiresAt })
      return {
        roomId,
        previewToken,
        expiresAt,
        availabilityRevision: 1,
        affectedReservations: rs.map(resView),
        affectedWaitlists: ws.map(waitView),
      }
    }
    const saved = previews.get(body.previewToken)
    if (saved?.fingerprint !== fingerprint || Date.parse(saved.expiresAt) <= now())
      fail('请重新预览', 'PREVIEW_STALE')
    previews.delete(body.previewToken)
    let closureId = null
    if (change.kind === 'weekly') rules.set(roomId, change.days)
    else if (change.kind === 'closure_create') {
      closureId = id()
      closures.unshift({
        ...change,
        id: closureId,
        roomId,
        status: 'active',
        createdAt: stamp(),
        releasedAt: null,
      })
    } else {
      closureId = change.closureId
      Object.assign(
        closures.find((c) => here(c) && c.id === closureId),
        { status: 'released', releasedAt: stamp() },
      )
    }
    const reason = change.kind === 'weekly' ? 'WEEKLY_RULE_CHANGED' : 'ROOM_CLOSED'
    for (const r of rs) {
      r.status = 'cancelled'
      r.cancellationReason = reason
      notify(r, 'RESERVATION_CANCELLED', '开放安排变更，预约已取消')
    }
    for (const w of ws) {
      w.status = 'cancelled'
      w.reason = reason
      notify(w, 'WAITLIST_ENDED', '开放安排变更，候补已结束')
    }
    return {
      roomId,
      closureId,
      availabilityRevision: 2,
      cancelledReservationCount: rs.length,
      endedWaitlistCount: ws.length,
      notificationCount: rs.length + ws.length,
    }
  }
  return {
    name: 'room-demo',
    configureServer(server) {
      server.middlewares.use('/api', async (req, res) => {
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.setHeader('Cache-Control', 'no-store')
        try {
          const url = new URL(req.url, 'http://localhost'),
            path = url.pathname
          const sid = req.headers.cookie?.match(/(?:^|; *)yanjian_demo=([a-f0-9-]+)/)?.[1]
          let session = sessions.get(sid)
          function create(user) {
            const token = id()
            sessions.delete(sid)
            const data = { user, csrfToken: id(), expiresAt: new Date(now() + 28800000).toISOString() }
            sessions.set(token, data)
            res.setHeader(
              'Set-Cookie',
              'yanjian_demo=' + token + '; HttpOnly; Path=/api; SameSite=Lax; Max-Age=28800',
            )
            return data
          }
          let raw = ''
          for await (const chunk of req) raw += chunk
          const body = raw ? JSON.parse(raw) : {}
          let result
          if (req.method !== 'GET' && (!session || session.csrfToken !== req.headers['x-csrf-token']))
            fail('请重新登录', 'CSRF_INVALID', 403)
          if (path === '/config') result = { ...config, serverTime: stamp() }
          else if (path === '/auth/session') result = session || create(null)
          else if (path === '/auth/login') {
            const account = users.find((a) => a.user.username === body.username)
            if (!account || !scryptSync(body.password, account.user.id, 32).equals(account.digest))
              fail('账号或密码错误', 'INVALID_CREDENTIALS', 401)
            result = create(account.user)
          } else if (path === '/auth/register') {
            if (users.some((a) => a.user.username === body.username))
              fail('用户名已存在', 'USERNAME_TAKEN')
            result = addUser(body.username, body.displayName, body.password)
            res.statusCode = 201
          } else if (path === '/auth/logout') sessions.delete(sid)
          else {
            if (!session?.user) fail('请登录', 'AUTH_REQUIRED', 401)
            result = handle(path, Object.fromEntries(url.searchParams), req.method, body, session.user)
            if (req.method === 'POST' && ['/reservations', '/waitlists', '/admin/rooms'].includes(path))
              res.statusCode = 201
          }
          if (result === undefined) {
            res.statusCode = 204
            res.end()
            return
          }
          const json = JSON.stringify(result)
          if (['/schedule', '/me/state'].includes(path)) {
            const tag = '"' + hash(session.user.id + req.url + json) + '"'
            res.setHeader('ETag', tag)
            res.setHeader('Cache-Control', 'private, no-cache')
            res.setHeader('Vary', 'Cookie')
            if (req.headers['if-none-match'] === tag) {
              res.statusCode = 304
              res.end()
              return
            }
          }
          res.end(json)
        } catch (e) {
          res.statusCode = e.status || 500
          res.end(JSON.stringify({ code: e.code || 'INTERNAL_ERROR', message: e.message }))
        }
      })
    },
  }
}
