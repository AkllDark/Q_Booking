-- ตารางของระบบคิว (Spec v2 ข้อ 6)
-- รันครั้งเดียวกับฐานข้อมูลเปล่า แล้วตามด้วย 002_functions.sql
-- ให้รันบน Q_DEV และทดสอบก่อน จึงค่อยรันบน Q_PRO

BEGIN;

CREATE TABLE public.shop_settings (
  id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  is_open BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO public.shop_settings (id) VALUES (1);

CREATE TABLE public.daily_counters (
  queue_date DATE PRIMARY KEY,
  last_number INT NOT NULL CHECK (last_number > 0)
);

CREATE TABLE public.queues (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- รหัสที่เครื่องลูกค้าสร้างก่อนส่ง ใช้กันได้ 2 คิวเมื่อส่งซ้ำ (เพิ่มจาก Spec v2)
  request_id UUID NOT NULL,
  queue_date DATE NOT NULL,
  seq_no INT NOT NULL CHECK (seq_no > 0),
  queue_code VARCHAR(10) NOT NULL,
  customer_name VARCHAR(100) NOT NULL CHECK (btrim(customer_name) <> ''),
  phone VARCHAR(10) CHECK (phone ~ '^0[0-9]{8,9}$'),
  party_size INT NOT NULL CHECK (party_size BETWEEN 1 AND 20),
  status VARCHAR(12) NOT NULL DEFAULT 'waiting'
    CHECK (status IN ('waiting','serving','done','skipped','cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_called_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  UNIQUE (queue_date, seq_no),
  UNIQUE (queue_date, request_id)
);
CREATE INDEX idx_queues_status ON public.queues (queue_date, status, seq_no);
-- เรียกได้ทีละ 1 คิวต่อวัน
CREATE UNIQUE INDEX one_serving_per_day ON public.queues (queue_date)
  WHERE status = 'serving';

CREATE TABLE public.queue_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  queue_id UUID NOT NULL REFERENCES public.queues(id),
  actor VARCHAR(10) NOT NULL CHECK (actor IN ('customer','staff')),
  action VARCHAR(20) NOT NULL
    CHECK (action IN ('create','call','recall','finish','skip','restore','cancel')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- หน้าเว็บแตะตารางตรงๆ ไม่ได้ ต้องผ่าน function เท่านั้น
-- เปิด RLS โดยไม่มี policy และถอนสิทธิ์ที่ Supabase ให้ไว้เป็นค่าเริ่มต้น
ALTER TABLE public.shop_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.queues ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.queue_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.shop_settings, public.daily_counters, public.queues, public.queue_events
  FROM PUBLIC, anon, authenticated;

COMMIT;
