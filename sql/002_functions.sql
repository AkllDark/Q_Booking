-- Function ที่หน้าเว็บเรียกใช้ (Spec v2 ข้อ 7) รันหลัง 001_tables.sql รันซ้ำได้
--
-- * SECURITY DEFINER: ทำงานด้วยสิทธิ์เจ้าของ จึงอ่านและเขียนตารางที่ปิดไว้ได้
-- * search_path ว่าง: ทุกชื่อต้องระบุ schema กันการสวมรอยชื่อตารางหรือ function
-- * error ส่งเป็นรหัส เช่น CLOSED, CONFLICT ตรงกับ ERROR_TEXT ใน js/ui.js
-- * server_time: เวลาของฐานข้อมูล ให้หน้าจอใช้แทนนาฬิกาเครื่องที่อาจไม่ตรง
-- * ทุก function ที่แก้ข้อมูลล็อกแถวของ shop_settings ก่อน จึงทำงานทีละรายการ
--
-- คำเตือน: ยังไม่มีล็อกอิน ใครมี publishable key ก็เรียก staff_* ได้
-- ใช้ข้อมูลสมมติเท่านั้น จนกว่าจะเพิ่มล็อกอิน

BEGIN;

-- ---------- ตัวช่วยภายใน หน้าเว็บเรียกไม่ได้ ----------

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;

-- วันของร้าน ตัดวัน 00:00 ตามเวลาไทย
CREATE OR REPLACE FUNCTION private.shop_today() RETURNS DATE
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT (now() AT TIME ZONE 'Asia/Bangkok')::date;
$$;

-- รอให้รายการอื่นเสร็จก่อน แล้วคืนค่าว่าเปิดรับคิวอยู่ไหม
CREATE OR REPLACE FUNCTION private.lock_shop() RETURNS BOOLEAN
LANGUAGE sql VOLATILE SET search_path = '' AS $$
  SELECT is_open FROM public.shop_settings WHERE id = 1 FOR UPDATE;
$$;

CREATE OR REPLACE FUNCTION private.log_event(p_queue_id UUID, p_actor TEXT, p_action TEXT) RETURNS VOID
LANGUAGE sql VOLATILE SET search_path = '' AS $$
  INSERT INTO public.queue_events (queue_id, actor, action) VALUES (p_queue_id, p_actor, p_action);
$$;

-- ล็อก แล้วคืนคิวที่กำลังเรียก ถ้าไม่ตรงกับที่หน้าจอเห็นให้ปฏิเสธ
CREATE OR REPLACE FUNCTION private.expect_current(p_seen_id UUID) RETURNS UUID
LANGUAGE plpgsql VOLATILE SET search_path = '' AS $$
DECLARE
  v_id UUID;
BEGIN
  PERFORM private.lock_shop();
  SELECT id INTO v_id FROM public.queues
    WHERE queue_date = private.shop_today() AND status = 'serving';
  IF v_id IS DISTINCT FROM p_seen_id THEN RAISE EXCEPTION 'CONFLICT'; END IF;
  RETURN v_id;
END $$;

-- ย้ายสถานะคิวของวันนี้ ถ้าสถานะเดิมไม่อยู่ในรายการที่อนุญาตให้ปฏิเสธ
CREATE OR REPLACE FUNCTION private.move_queue(
  p_id UUID, p_from TEXT[], p_to TEXT, p_actor TEXT, p_action TEXT
) RETURNS VOID
LANGUAGE plpgsql VOLATILE SET search_path = '' AS $$
BEGIN
  PERFORM private.lock_shop();
  UPDATE public.queues SET
    status = p_to,
    last_called_at = CASE p_to WHEN 'serving' THEN now() WHEN 'waiting' THEN NULL ELSE last_called_at END,
    finished_at = CASE WHEN p_to IN ('done', 'cancelled') THEN now() END
  WHERE id = p_id AND queue_date = private.shop_today() AND status = ANY (p_from);
  IF NOT FOUND THEN RAISE EXCEPTION 'CONFLICT'; END IF;
  PERFORM private.log_event(p_id, p_actor, p_action);
END $$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA private FROM PUBLIC, anon, authenticated;

-- ---------- ลูกค้า ----------

CREATE OR REPLACE FUNCTION public.get_shop_status() RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'server_time', now(),
    'is_open', (SELECT is_open FROM public.shop_settings WHERE id = 1),
    'now_serving', (SELECT queue_code FROM public.queues
      WHERE queue_date = private.shop_today() AND status = 'serving'),
    'waiting_count', (SELECT count(*) FROM public.queues
      WHERE queue_date = private.shop_today() AND status = 'waiting')
  );
$$;

-- p_request_id เดิมในวันเดียวกันได้คิวเดิมเสมอ แม้ร้านเพิ่งปิดรับคิว
CREATE OR REPLACE FUNCTION public.create_queue(
  p_name TEXT, p_party_size INT, p_phone TEXT, p_request_id UUID
) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_today DATE := private.shop_today();
  v_name TEXT := regexp_replace(coalesce(p_name, ''), '^\s+|\s+$', '', 'g');
  v_phone TEXT := nullif(p_phone, '');
  v_open BOOLEAN;
  v_no INT;
  v_id UUID;
  v_code TEXT;
BEGIN
  IF p_request_id IS NULL THEN RAISE EXCEPTION 'BAD_REQUEST'; END IF;
  v_open := private.lock_shop();

  SELECT id, queue_code INTO v_id, v_code FROM public.queues
    WHERE queue_date = v_today AND request_id = p_request_id;
  IF FOUND THEN RETURN jsonb_build_object('id', v_id, 'queue_code', v_code); END IF;

  IF v_open IS NOT TRUE THEN RAISE EXCEPTION 'CLOSED'; END IF;
  IF length(v_name) NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'BAD_NAME'; END IF;
  IF p_party_size IS NULL OR p_party_size NOT BETWEEN 1 AND 20 THEN RAISE EXCEPTION 'BAD_PARTY_SIZE'; END IF;
  IF v_phone !~ '^0[0-9]{8,9}$' THEN RAISE EXCEPTION 'BAD_PHONE'; END IF;

  INSERT INTO public.daily_counters AS c (queue_date, last_number) VALUES (v_today, 1)
    ON CONFLICT (queue_date) DO UPDATE SET last_number = c.last_number + 1
    RETURNING last_number INTO v_no;
  -- เกิน 999 ให้เป็น A1000 (lpad อย่างเดียวจะตัดเลขทิ้ง)
  v_code := 'A' || lpad(v_no::text, greatest(3, length(v_no::text)), '0');

  INSERT INTO public.queues (request_id, queue_date, seq_no, queue_code, customer_name, phone, party_size)
    VALUES (p_request_id, v_today, v_no, v_code, v_name, v_phone, p_party_size)
    RETURNING id INTO v_id;
  PERFORM private.log_event(v_id, 'customer', 'create');
  RETURN jsonb_build_object('id', v_id, 'queue_code', v_code);
END $$;

-- ไม่พบคิวคืนค่า null ส่วนคิวของวันก่อนได้สถานะ expired
CREATE OR REPLACE FUNCTION public.get_ticket(p_id UUID) RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'id', q.id,
    'queue_code', q.queue_code,
    'customer_name', q.customer_name,
    'party_size', q.party_size,
    'status', CASE WHEN q.queue_date = private.shop_today() THEN q.status ELSE 'expired' END,
    'created_at', q.created_at,
    'last_called_at', q.last_called_at,
    'ahead', (SELECT count(*) FROM public.queues w
      WHERE w.queue_date = private.shop_today() AND w.status = 'waiting' AND w.seq_no < q.seq_no),
    'now_serving', (SELECT s.queue_code FROM public.queues s
      WHERE s.queue_date = private.shop_today() AND s.status = 'serving')
  )
  FROM public.queues q WHERE q.id = p_id;
$$;

CREATE OR REPLACE FUNCTION public.cancel_my_queue(p_id UUID) RETURNS VOID
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  SELECT private.move_queue(p_id, ARRAY['waiting'], 'cancelled', 'customer', 'cancel');
$$;

-- ---------- จอร้าน: ห้ามส่งชื่อ เบอร์ และจำนวนคน ----------

CREATE OR REPLACE FUNCTION public.get_display() RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT public.get_shop_status() || jsonb_build_object(
    'last_called_at', (SELECT last_called_at FROM public.queues
      WHERE queue_date = private.shop_today() AND status = 'serving'),
    'next', (SELECT coalesce(jsonb_agg(n.queue_code ORDER BY n.seq_no), '[]'::jsonb)
      FROM (SELECT queue_code, seq_no FROM public.queues
        WHERE queue_date = private.shop_today() AND status = 'waiting'
        ORDER BY seq_no LIMIT 5) n)
  );
$$;

-- ---------- พนักงาน ----------

CREATE OR REPLACE FUNCTION public.staff_get_queues() RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH t AS (
    SELECT status, seq_no, jsonb_build_object(
      'id', id, 'queue_code', queue_code, 'customer_name', customer_name, 'party_size', party_size,
      'phone', phone, 'status', status, 'created_at', created_at, 'last_called_at', last_called_at
    ) AS item
    FROM public.queues WHERE queue_date = private.shop_today()
  )
  SELECT jsonb_build_object(
    'server_time', now(),
    'is_open', (SELECT is_open FROM public.shop_settings WHERE id = 1),
    'serving', (SELECT item FROM t WHERE status = 'serving'),
    'waiting', (SELECT coalesce(jsonb_agg(item ORDER BY seq_no), '[]'::jsonb) FROM t WHERE status = 'waiting'),
    'skipped', (SELECT coalesce(jsonb_agg(item ORDER BY seq_no), '[]'::jsonb) FROM t WHERE status = 'skipped'),
    'done_count', (SELECT count(*) FROM t WHERE status = 'done')
  );
$$;

-- p_seen_id = id ของคิวปัจจุบันที่หน้าจอเห็น (null ถ้าไม่มี) คืนค่าเลขคิวที่เรียก
CREATE OR REPLACE FUNCTION public.staff_next(p_seen_id UUID) RETURNS TEXT
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_current UUID := private.expect_current(p_seen_id);
  v_next UUID;
  v_code TEXT;
BEGIN
  SELECT id, queue_code INTO v_next, v_code FROM public.queues
    WHERE queue_date = private.shop_today() AND status = 'waiting'
    ORDER BY seq_no LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'NO_WAITING'; END IF;
  IF v_current IS NOT NULL THEN
    PERFORM private.move_queue(v_current, ARRAY['serving'], 'done', 'staff', 'finish');
  END IF;
  PERFORM private.move_queue(v_next, ARRAY['waiting'], 'serving', 'staff', 'call');
  RETURN v_code;
END $$;

CREATE OR REPLACE FUNCTION public.staff_finish(p_seen_id UUID) RETURNS VOID
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  SELECT private.move_queue(private.expect_current(p_seen_id), ARRAY['serving'], 'done', 'staff', 'finish');
$$;

CREATE OR REPLACE FUNCTION public.staff_recall(p_seen_id UUID) RETURNS VOID
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  SELECT private.move_queue(private.expect_current(p_seen_id), ARRAY['serving'], 'serving', 'staff', 'recall');
$$;

CREATE OR REPLACE FUNCTION public.staff_skip(p_seen_id UUID) RETURNS VOID
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  SELECT private.move_queue(private.expect_current(p_seen_id), ARRAY['serving'], 'skipped', 'staff', 'skip');
$$;

CREATE OR REPLACE FUNCTION public.staff_restore(p_id UUID) RETURNS VOID
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  SELECT private.move_queue(p_id, ARRAY['skipped'], 'waiting', 'staff', 'restore');
$$;

CREATE OR REPLACE FUNCTION public.staff_cancel(p_id UUID) RETURNS VOID
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  SELECT private.move_queue(p_id, ARRAY['waiting', 'skipped'], 'cancelled', 'staff', 'cancel');
$$;

CREATE OR REPLACE FUNCTION public.staff_set_open(p_open BOOLEAN) RETURNS VOID
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.shop_settings SET is_open = p_open, updated_at = now() WHERE id = 1;
$$;

-- ---------- สิทธิ์: ปิดทั้งหมดก่อน แล้วเปิดให้หน้าเว็บ (anon) ----------
-- เมื่อเพิ่มล็อกอิน ให้เปลี่ยนชุด staff_* จาก anon เป็น authenticated

REVOKE ALL ON FUNCTION
  public.get_shop_status(), public.create_queue(TEXT, INT, TEXT, UUID), public.get_ticket(UUID),
  public.cancel_my_queue(UUID), public.get_display(),
  public.staff_get_queues(), public.staff_next(UUID), public.staff_finish(UUID), public.staff_recall(UUID),
  public.staff_skip(UUID), public.staff_restore(UUID), public.staff_cancel(UUID), public.staff_set_open(BOOLEAN)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.get_shop_status(), public.create_queue(TEXT, INT, TEXT, UUID), public.get_ticket(UUID),
  public.cancel_my_queue(UUID), public.get_display()
TO anon;

GRANT EXECUTE ON FUNCTION
  public.staff_get_queues(), public.staff_next(UUID), public.staff_finish(UUID), public.staff_recall(UUID),
  public.staff_skip(UUID), public.staff_restore(UUID), public.staff_cancel(UUID), public.staff_set_open(BOOLEAN)
TO anon;

COMMIT;
