CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username varchar(32) NOT NULL CONSTRAINT users_username_key UNIQUE,
  display_name varchar(40) NOT NULL CHECK (char_length(display_name) >= 1),
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (username ~ '^[a-z][a-z0-9_]{2,31}$')
);
CREATE TABLE rooms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(80) NOT NULL CHECK (char_length(name) >= 1),
  location varchar(120) NOT NULL CHECK (char_length(location) >= 1),
  capacity integer NOT NULL CHECK (capacity BETWEEN 1 AND 100),
  description varchar(1000) NOT NULL DEFAULT '',
  availability_revision integer NOT NULL DEFAULT 1 CHECK (availability_revision >= 1)
);
CREATE TABLE slot_definitions (
  slot_index smallint PRIMARY KEY CHECK (slot_index BETWEEN 1 AND 6),
  start_time time NOT NULL,
  end_time time NOT NULL,
  CHECK (start_time = time '08:00' + (slot_index - 1) * interval '2 hours'),
  CHECK (end_time = time '10:00' + (slot_index - 1) * interval '2 hours')
);
CREATE TABLE weekly_openings (
  room_id uuid NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  weekday smallint NOT NULL CHECK (weekday BETWEEN 1 AND 7),
  slot_index smallint NOT NULL REFERENCES slot_definitions(slot_index),
  PRIMARY KEY (room_id, weekday, slot_index)
);
CREATE TABLE closures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES rooms(id),
  date date NOT NULL,
  reason varchar(200) NOT NULL CHECK (char_length(reason) >= 1),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  released_at timestamptz
);
CREATE INDEX closures_active_lookup ON closures(room_id, date) WHERE released_at IS NULL;
CREATE TABLE closure_slots (
  closure_id uuid NOT NULL REFERENCES closures(id),
  slot_index smallint NOT NULL REFERENCES slot_definitions(slot_index),
  PRIMARY KEY (closure_id, slot_index)
);
CREATE TABLE reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  room_id uuid NOT NULL REFERENCES rooms(id),
  date date NOT NULL,
  slot_index smallint NOT NULL REFERENCES slot_definitions(slot_index),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  purpose varchar(200) NOT NULL CHECK (char_length(purpose) >= 1),
  attendees integer NOT NULL CHECK (attendees BETWEEN 1 AND 100),
  status text NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'cancelled')),
  cancellation_reason text CHECK (cancellation_reason IN ('USER_CANCELLED', 'WEEKLY_RULE_CHANGED', 'ROOM_CLOSED')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((status = 'confirmed' AND cancellation_reason IS NULL) OR (status = 'cancelled' AND cancellation_reason IS NOT NULL)),
  CHECK (starts_at = (date + time '08:00' + (slot_index - 1) * interval '2 hours') AT TIME ZONE 'Asia/Shanghai'),
  CHECK (ends_at = starts_at + interval '2 hours')
);
CREATE UNIQUE INDEX reservations_room_slot_confirmed ON reservations(room_id, date, slot_index) WHERE status = 'confirmed';
CREATE UNIQUE INDEX reservations_user_slot_confirmed ON reservations(user_id, date, slot_index) WHERE status = 'confirmed';
CREATE INDEX reservations_user_state_time ON reservations(user_id, status, starts_at);
CREATE INDEX reservations_room_date ON reservations(room_id, date);
CREATE TABLE waitlist_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  room_id uuid NOT NULL REFERENCES rooms(id),
  date date NOT NULL,
  slot_index smallint NOT NULL REFERENCES slot_definitions(slot_index),
  purpose varchar(200) NOT NULL CHECK (char_length(purpose) >= 1),
  attendees integer NOT NULL CHECK (attendees BETWEEN 1 AND 100),
  queue_order bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'promoted', 'cancelled', 'expired', 'ineligible')),
  reason text CHECK (reason IN ('USER_CANCELLED', 'OTHER_ROOM_RESERVED', 'WAITLIST_CLOSED', 'USER_QUOTA_REACHED', 'USER_TIME_CONFLICT', 'CAPACITY_CHANGED', 'ROOM_CLOSED', 'WEEKLY_RULE_CHANGED')),
  promoted_reservation_id uuid REFERENCES reservations(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((status = 'promoted') = (promoted_reservation_id IS NOT NULL))
);
CREATE UNIQUE INDEX waitlists_user_room_slot_waiting ON waitlist_entries(user_id, room_id, date, slot_index) WHERE status = 'waiting';
CREATE INDEX waitlists_queue ON waitlist_entries(room_id, date, slot_index, status, queue_order);
CREATE INDEX waitlists_user_state_date ON waitlist_entries(user_id, status, date);
CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  type text NOT NULL CHECK (type IN ('WAITLIST_PROMOTED', 'WAITLIST_ENDED', 'RESERVATION_CANCELLED')),
  message varchar(300) NOT NULL CHECK (char_length(message) >= 1),
  reservation_id uuid REFERENCES reservations(id),
  waitlist_id uuid REFERENCES waitlist_entries(id),
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX notifications_user_created ON notifications(user_id, created_at DESC, id DESC);
CREATE INDEX notifications_unread ON notifications(user_id) WHERE read_at IS NULL;
CREATE TABLE user_sessions (
  sid varchar PRIMARY KEY,
  sess json NOT NULL,
  expire timestamp(6) NOT NULL
);
CREATE INDEX user_sessions_expire ON user_sessions(expire);
