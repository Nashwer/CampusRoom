INSERT INTO slot_definitions(slot_index, start_time, end_time)
SELECT i, time '08:00' + (i - 1) * interval '2 hours', time '10:00' + (i - 1) * interval '2 hours'
FROM generate_series(1, 6) AS i;
INSERT INTO rooms(id, name, location, capacity, description) VALUES
('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '研讨室A', '图书馆二层', 6, '配有白板'),
('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', '研讨室B', '图书馆三层', 8, '配有显示屏'),
('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac', '研讨室C', '教学楼一层', 4, '适合小组讨论');
INSERT INTO weekly_openings(room_id, weekday, slot_index)
SELECT r.id, d, s.slot_index FROM rooms r CROSS JOIN generate_series(1, 7) d CROSS JOIN slot_definitions s;
