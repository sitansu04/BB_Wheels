-- BB Wheels database (Postgres 15 or newer). Safe to run again on an existing database.

-- ------------------------------------------------------------------------------
-- 0. SIGN-IN AND FILES. Passwords, session keys and codes are stored only as hashes.
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT UNIQUE,
  phone TEXT UNIQUE, -- digits only, confirmed by an OTP
  password_hash TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS public.sessions (
  id TEXT PRIMARY KEY, -- SHA-256 of the key that the browser holds
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- The last OTP sent to each phone.
CREATE TABLE IF NOT EXISTS public.login_codes (
  phone TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0,
  sent_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS public.stored_files (
  id TEXT PRIMARY KEY, -- <folder>/<record id>/<kind>
  content_type TEXT NOT NULL,
  body BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Links that open one file for a few minutes.
CREATE TABLE IF NOT EXISTS public.file_links (
  id TEXT PRIMARY KEY, -- SHA-256 of the secret in the link
  file_id TEXT NOT NULL REFERENCES public.stored_files(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL
);


-- ------------------------------------------------------------------------------
-- 1. COMPANIES AND ADMINISTRATORS
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  role VARCHAR(20) NOT NULL CHECK (role IN ('industry', 'vendor', 'admin')),
  full_name TEXT NOT NULL,
  company_name TEXT NOT NULL,
  gstin VARCHAR(20),
  pan VARCHAR(15),
  phone VARCHAR(20),
  email VARCHAR(255) NOT NULL,
  website TEXT,
  state VARCHAR(100) NOT NULL,
  city VARCHAR(100) NOT NULL,
  pin_code VARCHAR(10),
  business_category VARCHAR(150),
  verified BOOLEAN DEFAULT FALSE,
  verified_at TIMESTAMPTZ,
  verified_by UUID,
  notification_push BOOLEAN DEFAULT TRUE,
  notification_email BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL
);

-- Adds the approval record to databases created before it existed.
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS verified_by UUID;

-- The most a transporter can carry at one time, in tonnes. Declared by the company, not checked.
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS max_capacity_tonnes NUMERIC(12, 2) CHECK (max_capacity_tonnes > 0);

-- KYC progress. "verified" stays the single switch that allows posting and booking.
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS kyc_submitted_at TIMESTAMPTZ;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS kyc_rejection_reason TEXT;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS gst_legal_name TEXT; -- as shown in the GST records
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS gst_checked_at TIMESTAMPTZ;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS kyc_note TEXT; -- for administrators
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS kyc_manual_only BOOLEAN DEFAULT FALSE NOT NULL;

-- One current file per document type. The files are in the stored_files table.
CREATE TABLE IF NOT EXISTS public.kyc_documents (
  id TEXT PRIMARY KEY, -- <profile id>/<kind>, also the file's path in storage
  profile_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  kind VARCHAR(30) NOT NULL CHECK (kind IN ('gst_certificate', 'pan_card', 'authorization_letter')),
  file_name TEXT NOT NULL,
  content_type TEXT NOT NULL,
  uploaded_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- ------------------------------------------------------------------------------
-- 2. ALERTS
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.notifications (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::TEXT,
  user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  type VARCHAR(30) NOT NULL CHECK (type IN ('tender_alert', 'bid_received', 'bid_shortlisted', 'po_issued', 'system')),
  link TEXT,
  is_read BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL
);

ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('tender_alert', 'bid_received', 'bid_shortlisted', 'po_issued', 'system', 'freight'));
-- The message before its values are filled in, so the app can show it in another language.
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS template TEXT;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS params JSONB;

-- ------------------------------------------------------------------------------
-- 3. FREIGHT LOADS (one company posts a load, many carriers each book a part)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.freight_loads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shipper_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  shipper_name TEXT NOT NULL,
  material TEXT NOT NULL,
  pickup TEXT NOT NULL,
  dropoff TEXT NOT NULL,
  total_tonnes NUMERIC(12, 2) NOT NULL CHECK (total_tonnes > 0),
  booked_tonnes NUMERIC(12, 2) NOT NULL DEFAULT 0,
  rate_per_tonne NUMERIC(12, 2) NOT NULL CHECK (rate_per_tonne > 0),
  ready_date DATE NOT NULL,
  is_open BOOLEAN GENERATED ALWAYS AS (booked_tonnes < total_tonnes) STORED,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT freight_not_overbooked CHECK (booked_tonnes >= 0 AND booked_tonnes <= total_tonnes)
);

-- Route, price and contacts are copied in, so a booking keeps the terms that were agreed.
CREATE TABLE IF NOT EXISTS public.freight_bookings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  load_id UUID NOT NULL REFERENCES public.freight_loads(id) ON DELETE CASCADE,
  shipper_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  shipper_name TEXT NOT NULL,
  shipper_phone TEXT,
  carrier_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  carrier_name TEXT NOT NULL,
  carrier_phone TEXT,
  material TEXT NOT NULL,
  pickup TEXT NOT NULL,
  dropoff TEXT NOT NULL,
  ready_date DATE NOT NULL,
  rate_per_tonne NUMERIC(12, 2) NOT NULL,
  tonnes NUMERIC(12, 2) NOT NULL CHECK (tonnes > 0),
  status TEXT NOT NULL DEFAULT 'BOOKED',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- The exact spots: full address and map position.
ALTER TABLE public.freight_loads
  ADD COLUMN IF NOT EXISTS pickup_address TEXT,
  ADD COLUMN IF NOT EXISTS pickup_lat DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS pickup_lng DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS dropoff_address TEXT,
  ADD COLUMN IF NOT EXISTS dropoff_lat DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS dropoff_lng DOUBLE PRECISION;
ALTER TABLE public.freight_bookings
  ADD COLUMN IF NOT EXISTS pickup_address TEXT,
  ADD COLUMN IF NOT EXISTS pickup_lat DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS pickup_lng DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS dropoff_address TEXT,
  ADD COLUMN IF NOT EXISTS dropoff_lat DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS dropoff_lng DOUBLE PRECISION;
-- Road distance for trucks, filled in by the backend after a load is posted.
ALTER TABLE public.freight_loads
  ADD COLUMN IF NOT EXISTS road_km DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS road_minutes INTEGER;
-- The road line is long, so it is kept apart from the load and read only when a map is opened.
CREATE TABLE IF NOT EXISTS public.freight_paths (
  load_id UUID PRIMARY KEY REFERENCES public.freight_loads(id) ON DELETE CASCADE,
  path TEXT NOT NULL
);
ALTER TABLE public.freight_bookings DROP CONSTRAINT IF EXISTS freight_bookings_status_check;
ALTER TABLE public.freight_bookings ADD CONSTRAINT freight_bookings_status_check
  CHECK (status IN ('BOOKED', 'READY', 'PICKED_UP', 'ON_THE_WAY', 'DELIVERED', 'CANCELLED', 'RELEASED'));
-- When each later step happened, e.g. {"PICKED_UP": "2026-12-29T10:00:00Z"}. Booking time is created_at.
ALTER TABLE public.freight_bookings ADD COLUMN IF NOT EXISTS status_times JSONB NOT NULL DEFAULT '{}';
-- Goes up on every edit. A booking or offer names the version it was made for, so nobody is held to terms they did not see.
ALTER TABLE public.freight_loads ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;

-- BB Wheels switches, changed by an administrator. Always exactly one row.
CREATE TABLE IF NOT EXISTS public.freight_settings (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
  allow_edit BOOLEAN NOT NULL DEFAULT TRUE,
  allow_offers BOOLEAN NOT NULL DEFAULT FALSE
);
-- A booking not picked up this many days after the ready date can be released by the load owner.
ALTER TABLE public.freight_settings ADD COLUMN IF NOT EXISTS release_days INTEGER NOT NULL DEFAULT 1 CHECK (release_days BETWEEN 1 AND 30);
-- The BB Wheels fee for each delivered tonne, before GST. 0 means no fee.
ALTER TABLE public.freight_settings ADD COLUMN IF NOT EXISTS fee_per_tonne NUMERIC(8, 2) NOT NULL DEFAULT 20 CHECK (fee_per_tonne >= 0);
INSERT INTO public.freight_settings (id) VALUES (TRUE) ON CONFLICT (id) DO NOTHING;

-- A transporter's own price for part of a load. It becomes a booking only if the load owner accepts it.
CREATE TABLE IF NOT EXISTS public.freight_offers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  load_id UUID NOT NULL REFERENCES public.freight_loads(id) ON DELETE CASCADE,
  load_version INTEGER NOT NULL,
  shipper_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  shipper_name TEXT NOT NULL,
  carrier_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  carrier_name TEXT NOT NULL,
  material TEXT NOT NULL,
  pickup TEXT NOT NULL,
  dropoff TEXT NOT NULL,
  tonnes NUMERIC(12, 2) NOT NULL CHECK (tonnes > 0),
  rate_per_tonne NUMERIC(12, 2) NOT NULL CHECK (rate_per_tonne > 0),
  -- CLOSED: the load changed or filled up, the transporter booked directly, or offers were switched off.
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ACCEPTED', 'DECLINED', 'WITHDRAWN', 'CLOSED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_freight_offers_one_pending ON public.freight_offers(load_id, carrier_id) WHERE status = 'PENDING';
CREATE INDEX IF NOT EXISTS idx_freight_offers_shipper ON public.freight_offers(shipper_id);
CREATE INDEX IF NOT EXISTS idx_freight_offers_carrier ON public.freight_offers(carrier_id);

-- The smallest part a transporter may book. The last tonnes of a load can always be booked.
ALTER TABLE public.freight_loads ADD COLUMN IF NOT EXISTS min_tonnes NUMERIC(12, 2) CHECK (min_tonnes > 0);
-- What arrived, as entered by the transporter. The load owner then confirms it or reports a problem.
ALTER TABLE public.freight_bookings
  ADD COLUMN IF NOT EXISTS delivered_tonnes NUMERIC(12, 2) CHECK (delivered_tonnes > 0),
  ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS problem TEXT;

-- One current file per kind. The files are in the stored_files table.
CREATE TABLE IF NOT EXISTS public.freight_documents (
  id TEXT PRIMARY KEY, -- <booking id>/<kind>, also the file's path in storage
  booking_id UUID NOT NULL REFERENCES public.freight_bookings(id) ON DELETE CASCADE,
  shipper_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  carrier_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('receipt', 'lorry_receipt', 'eway_bill', 'invoice')),
  file_name TEXT NOT NULL,
  uploaded_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_freight_documents_shipper ON public.freight_documents(shipper_id);
CREATE INDEX IF NOT EXISTS idx_freight_documents_carrier ON public.freight_documents(carrier_id);

-- A record of money paid outside BB Wheels. Nothing is transferred here.
CREATE TABLE IF NOT EXISTS public.freight_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id UUID NOT NULL REFERENCES public.freight_bookings(id) ON DELETE CASCADE,
  shipper_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  carrier_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('ADVANCE', 'BALANCE')),
  amount NUMERIC(16, 2) NOT NULL CHECK (amount > 0),
  paid_on DATE NOT NULL,
  reference TEXT,
  received_at TIMESTAMPTZ, -- set when the transporter says it arrived
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_freight_payments_booking ON public.freight_payments(booking_id);
CREATE INDEX IF NOT EXISTS idx_freight_payments_shipper ON public.freight_payments(shipper_id);
CREATE INDEX IF NOT EXISTS idx_freight_payments_carrier ON public.freight_payments(carrier_id);

-- The fee is fixed when a load is posted and copied to its bookings. Null means the load was posted before there was a fee.
ALTER TABLE public.freight_loads ADD COLUMN IF NOT EXISTS fee_per_tonne NUMERIC(8, 2) CHECK (fee_per_tonne >= 0);
ALTER TABLE public.freight_bookings ADD COLUMN IF NOT EXISTS fee_per_tonne NUMERIC(8, 2) CHECK (fee_per_tonne >= 0);
-- Online payments of the BB Wheels fee. Marked PAID only after the payment gateway confirms it.
-- These are accounting records, so a booking with one cannot be deleted.
CREATE TABLE IF NOT EXISTS public.freight_fee_orders (
  id TEXT PRIMARY KEY, -- also the order number at the gateway
  booking_id UUID NOT NULL REFERENCES public.freight_bookings(id) ON DELETE RESTRICT,
  shipper_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  attempt INTEGER NOT NULL,
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  gst NUMERIC(14, 2) NOT NULL CHECK (gst >= 0),
  total NUMERIC(14, 2) NOT NULL CHECK (total = amount + gst),
  status TEXT NOT NULL DEFAULT 'CREATED' CHECK (status IN ('CREATED', 'PAID')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  paid_at TIMESTAMPTZ,
  UNIQUE (booking_id, attempt)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_freight_fee_orders_paid_once ON public.freight_fee_orders(booking_id) WHERE status = 'PAID';
CREATE INDEX IF NOT EXISTS idx_freight_fee_orders_shipper ON public.freight_fee_orders(shipper_id);

-- Each side rates the other once per delivered booking.
CREATE TABLE IF NOT EXISTS public.freight_ratings (
  booking_id UUID NOT NULL REFERENCES public.freight_bookings(id) ON DELETE CASCADE,
  rater_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  rated_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  stars INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (booking_id, rater_id)
);
CREATE INDEX IF NOT EXISTS idx_freight_ratings_rated ON public.freight_ratings(rated_id);
CREATE INDEX IF NOT EXISTS idx_freight_ratings_rater ON public.freight_ratings(rater_id);

-- Routes a transporter wants to hear about. An empty place means anywhere.
CREATE TABLE IF NOT EXISTS public.freight_routes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  carrier_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  pickup TEXT NOT NULL,
  dropoff TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (pickup <> '' OR dropoff <> '')
);
CREATE INDEX IF NOT EXISTS idx_freight_routes_carrier ON public.freight_routes(carrier_id);

CREATE INDEX IF NOT EXISTS idx_freight_loads_open ON public.freight_loads(is_open, created_at);
CREATE INDEX IF NOT EXISTS idx_freight_loads_shipper ON public.freight_loads(shipper_id);
CREATE INDEX IF NOT EXISTS idx_freight_bookings_load ON public.freight_bookings(load_id);
CREATE INDEX IF NOT EXISTS idx_freight_bookings_shipper ON public.freight_bookings(shipper_id);
CREATE INDEX IF NOT EXISTS idx_freight_bookings_carrier ON public.freight_bookings(carrier_id);

-- ------------------------------------------------------------------------------
-- 4. TRUCK PASSES (one per truck trip). Weights come only from machines, never from a person.
-- ------------------------------------------------------------------------------
-- The rules of a load that uses passes, e.g. {"expiry_hours": 48, "tds_percent": 2}. Null: the trip is recorded by hand.
ALTER TABLE public.freight_loads ADD COLUMN IF NOT EXISTS trip_rules JSONB;
ALTER TABLE public.freight_bookings ADD COLUMN IF NOT EXISTS uses_passes BOOLEAN NOT NULL DEFAULT FALSE;
-- Clean trips are paid this many days after delivery.
ALTER TABLE public.freight_settings ADD COLUMN IF NOT EXISTS pay_days INTEGER NOT NULL DEFAULT 3 CHECK (pay_days BETWEEN 0 AND 7);
-- The share of loaded trucks picked at random for a surprise second weighing.
ALTER TABLE public.freight_settings ADD COLUMN IF NOT EXISTS reweigh_percent INTEGER NOT NULL DEFAULT 10 CHECK (reweigh_percent BETWEEN 0 AND 100);

-- Keys of machines and GPS units are stored only as SHA-256 hashes.
CREATE TABLE IF NOT EXISTS public.freight_trucks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  carrier_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  number TEXT NOT NULL,
  rfid TEXT NOT NULL,
  driver_name TEXT NOT NULL,
  driver_licence TEXT NOT NULL,
  max_load_tonnes NUMERIC(8, 3) NOT NULL CHECK (max_load_tonnes > 0),
  empty_tonnes NUMERIC(8, 3) NOT NULL CHECK (empty_tonnes > 0),
  gps_key_hash TEXT NOT NULL UNIQUE,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_freight_trucks_number ON public.freight_trucks(number) WHERE active;
CREATE UNIQUE INDEX IF NOT EXISTS idx_freight_trucks_rfid ON public.freight_trucks(rfid) WHERE active;
CREATE INDEX IF NOT EXISTS idx_freight_trucks_carrier ON public.freight_trucks(carrier_id);

CREATE TABLE IF NOT EXISTS public.freight_devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shipper_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('GATE', 'WEIGHBRIDGE', 'LAB')),
  side TEXT NOT NULL CHECK (side IN ('PICKUP', 'DROPOFF')),
  key_hash TEXT NOT NULL UNIQUE,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_freight_devices_shipper ON public.freight_devices(shipper_id);

-- Who loads the trucks. A MACHINE is paid to its contractor. A GANG is paid straight to the workers present that day.
CREATE TABLE IF NOT EXISTS public.freight_crews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shipper_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  code TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('MACHINE', 'GANG')),
  rate_per_tonne NUMERIC(10, 2) NOT NULL CHECK (rate_per_tonne > 0),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_freight_crews_code ON public.freight_crews(shipper_id, code) WHERE active;
CREATE TABLE IF NOT EXISTS public.freight_workers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  crew_id UUID NOT NULL REFERENCES public.freight_crews(id) ON DELETE CASCADE,
  shipper_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  card TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_freight_workers_card ON public.freight_workers(shipper_id, card) WHERE active;
-- The first time a worker's card is read at the gate each day.
CREATE TABLE IF NOT EXISTS public.freight_attendance (
  id TEXT PRIMARY KEY, -- <worker id>/<day>
  worker_id UUID NOT NULL REFERENCES public.freight_workers(id) ON DELETE CASCADE,
  crew_id UUID NOT NULL REFERENCES public.freight_crews(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_freight_attendance_crew ON public.freight_attendance(crew_id, day);

CREATE TABLE IF NOT EXISTS public.freight_passes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  booking_id UUID NOT NULL REFERENCES public.freight_bookings(id) ON DELETE RESTRICT,
  load_id UUID NOT NULL REFERENCES public.freight_loads(id) ON DELETE RESTRICT,
  shipper_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  carrier_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  truck_id UUID NOT NULL REFERENCES public.freight_trucks(id) ON DELETE RESTRICT,
  truck_number TEXT NOT NULL,
  driver_name TEXT NOT NULL,
  planned_tonnes NUMERIC(8, 3) NOT NULL CHECK (planned_tonnes > 0),
  expires_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'ISSUED' CHECK (status IN ('ISSUED', 'ENTERED', 'WEIGHED_EMPTY', 'ON_THE_WAY', 'DELIVERED', 'CANCELLED')),
  times JSONB NOT NULL DEFAULT '{}',
  empty_tonnes NUMERIC(8, 3),
  loaded_tonnes NUMERIC(8, 3) CHECK (loaded_tonnes > 0),
  delivered_tonnes NUMERIC(8, 3) CHECK (delivered_tonnes > 0),
  crew_id UUID REFERENCES public.freight_crews(id) ON DELETE RESTRICT,
  samples JSONB NOT NULL DEFAULT '{}',  -- {"PICKUP": {"moisture": 8, "ash": 30}, "DROPOFF": ...}
  photos JSONB NOT NULL DEFAULT '{}',   -- {"loaded": true, "delivered": true}
  reweigh_needed BOOLEAN NOT NULL DEFAULT FALSE,
  reweighed_tonnes NUMERIC(8, 3),
  seal_broken BOOLEAN NOT NULL DEFAULT FALSE,
  gps JSONB NOT NULL DEFAULT '{}',      -- the last position and counters, not the whole track
  -- Null until every record is in. Only CLEAN and RELEASED trips are ever paid.
  result TEXT CHECK (result IN ('CLEAN', 'HOLD', 'RELEASED', 'REJECTED')),
  problems JSONB NOT NULL DEFAULT '[]',
  settled_at TIMESTAMPTZ,               -- set by the payment service once the payments are worked out
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- A truck has one open pass at a time, so a trip cannot be counted twice.
CREATE UNIQUE INDEX IF NOT EXISTS idx_freight_passes_one_open ON public.freight_passes(truck_id) WHERE status IN ('ISSUED', 'ENTERED', 'WEIGHED_EMPTY', 'ON_THE_WAY');
CREATE INDEX IF NOT EXISTS idx_freight_passes_booking ON public.freight_passes(booking_id);
CREATE INDEX IF NOT EXISTS idx_freight_passes_shipper ON public.freight_passes(shipper_id);
CREATE INDEX IF NOT EXISTS idx_freight_passes_carrier ON public.freight_passes(carrier_id);
CREATE INDEX IF NOT EXISTS idx_freight_passes_unsettled ON public.freight_passes(status) WHERE settled_at IS NULL;

-- A manual change to a trip. The person asking gives a reason and the two other sides approve it.
CREATE TABLE IF NOT EXISTS public.freight_corrections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pass_id UUID NOT NULL REFERENCES public.freight_passes(id) ON DELETE RESTRICT,
  shipper_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  carrier_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  action TEXT NOT NULL CHECK (action IN ('RELEASE', 'REJECT')),
  delivered_tonnes NUMERIC(8, 3) CHECK (delivered_tonnes > 0),
  reason TEXT NOT NULL,
  asked_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  asked_name TEXT NOT NULL,
  shipper_ok BOOLEAN NOT NULL DEFAULT FALSE,
  carrier_ok BOOLEAN NOT NULL DEFAULT FALSE,
  admin_ok BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'DECLINED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_freight_corrections_one_pending ON public.freight_corrections(pass_id) WHERE status = 'PENDING';

-- Everything that happened, kept for good. Not linked to other tables, so nothing can remove a line.
CREATE TABLE IF NOT EXISTS public.freight_log (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  pass_id UUID,
  company_id UUID, -- for entries that are not about one trip
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_freight_log_pass ON public.freight_log(pass_id);
CREATE OR REPLACE FUNCTION public.freight_log_is_permanent() RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'The freight log cannot be changed' USING ERRCODE = 'BB403';
END;
$$ LANGUAGE plpgsql SET search_path = public;
DROP TRIGGER IF EXISTS freight_log_no_change ON public.freight_log;
CREATE TRIGGER freight_log_no_change BEFORE UPDATE OR DELETE ON public.freight_log FOR EACH ROW EXECUTE FUNCTION public.freight_log_is_permanent();
DROP TRIGGER IF EXISTS freight_log_no_truncate ON public.freight_log;
CREATE TRIGGER freight_log_no_truncate BEFORE TRUNCATE ON public.freight_log FOR EACH STATEMENT EXECUTE FUNCTION public.freight_log_is_permanent();

-- A driver's phone on one trip. Only the last position is kept, and it is erased when the trip ends.
CREATE TABLE IF NOT EXISTS public.freight_drivers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id UUID NOT NULL REFERENCES public.freight_bookings(id) ON DELETE CASCADE,
  pass_id UUID UNIQUE REFERENCES public.freight_passes(id) ON DELETE CASCADE, -- null if the load has no truck passes
  shipper_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  carrier_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  driver_name TEXT NOT NULL,
  truck_number TEXT,
  key_hash TEXT NOT NULL UNIQUE, -- SHA-256 of the secret in the driver's link
  lat DOUBLE PRECISION,
  lng DOUBLE PRECISION,
  accuracy_m INTEGER,
  seen_at TIMESTAMPTZ,
  ended_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT freight_drivers_forget CHECK (ended_at IS NULL OR (lat IS NULL AND lng IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_freight_drivers_booking ON public.freight_drivers(booking_id);
CREATE INDEX IF NOT EXISTS idx_freight_drivers_shipper ON public.freight_drivers(shipper_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_freight_drivers_carrier ON public.freight_drivers(carrier_id) WHERE ended_at IS NULL;
CREATE OR REPLACE FUNCTION public.end_driver_tracking() RETURNS TRIGGER AS $$
BEGIN
  UPDATE public.freight_drivers SET ended_at = NOW(), lat = NULL, lng = NULL, accuracy_m = NULL, seen_at = NULL
  WHERE ended_at IS NULL AND CASE WHEN TG_TABLE_NAME = 'freight_passes' THEN pass_id = NEW.id ELSE booking_id = NEW.id END;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql SET search_path = public;
DROP TRIGGER IF EXISTS freight_booking_ends_tracking ON public.freight_bookings;
CREATE TRIGGER freight_booking_ends_tracking AFTER UPDATE OF status ON public.freight_bookings
  FOR EACH ROW WHEN (NEW.status IN ('DELIVERED', 'CANCELLED', 'RELEASED')) EXECUTE FUNCTION public.end_driver_tracking();
DROP TRIGGER IF EXISTS freight_pass_ends_tracking ON public.freight_passes;
CREATE TRIGGER freight_pass_ends_tracking AFTER UPDATE OF status ON public.freight_passes
  FOR EACH ROW WHEN (NEW.status IN ('DELIVERED', 'CANCELLED')) EXECUTE FUNCTION public.end_driver_tracking();

-- ---- Written only by the payment service (backend/src/payments).
CREATE TABLE IF NOT EXISTS public.pay_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payee_id UUID NOT NULL, -- a transporter, a loading contractor or a worker
  owner_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  holder TEXT NOT NULL, -- the registered name of the payee, which the account must be in
  account_number TEXT NOT NULL,
  last4 TEXT GENERATED ALWAYS AS (RIGHT(account_number, 4)) STORED,
  ifsc TEXT NOT NULL,
  bank_name TEXT,
  name_at_bank TEXT, -- as the bank reported it, shown only to administrators
  -- REVIEW: an administrator must compare it with the uploaded proof.
  status TEXT NOT NULL DEFAULT 'REVIEW' CHECK (status IN ('VERIFIED', 'REVIEW', 'REJECTED')),
  note TEXT,
  proof_name TEXT, -- the file is <id>/bank_proof in the stored_files table
  is_primary BOOLEAN NOT NULL DEFAULT FALSE, -- gets the payments
  checked_by TEXT,
  checked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT pay_accounts_pay_verified_only CHECK (NOT is_primary OR status = 'VERIFIED'),
  UNIQUE (payee_id, account_number, ifsc)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pay_accounts_one_primary ON public.pay_accounts(payee_id) WHERE is_primary;
CREATE INDEX IF NOT EXISTS idx_pay_accounts_owner ON public.pay_accounts(owner_id);
CREATE TABLE IF NOT EXISTS public.trip_payments (
  id TEXT PRIMARY KEY, -- <pass id>-<payee id>, also the transfer number at the payout provider, so nobody is paid twice
  pass_id UUID NOT NULL REFERENCES public.freight_passes(id) ON DELETE RESTRICT,
  booking_id UUID NOT NULL REFERENCES public.freight_bookings(id) ON DELETE RESTRICT,
  shipper_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  payee_kind TEXT NOT NULL CHECK (payee_kind IN ('TRANSPORTER', 'LOADER', 'WORKER')),
  payee_id UUID NOT NULL,
  payee_name TEXT NOT NULL,
  tonnes NUMERIC(8, 3) NOT NULL,
  rate NUMERIC(12, 2) NOT NULL,
  gross NUMERIC(14, 2) NOT NULL CHECK (gross >= 0),
  shortage NUMERIC(14, 2) NOT NULL DEFAULT 0,
  penalty NUMERIC(14, 2) NOT NULL DEFAULT 0,
  tds NUMERIC(14, 2) NOT NULL DEFAULT 0,
  advance NUMERIC(14, 2) NOT NULL DEFAULT 0,
  net NUMERIC(14, 2) NOT NULL CHECK (net >= 0),
  due_on DATE NOT NULL,
  -- SENT: handed to the bank, not confirmed yet.
  status TEXT NOT NULL DEFAULT 'WAITING' CHECK (status IN ('WAITING', 'SENT', 'PAID', 'FAILED')),
  attempt INTEGER NOT NULL DEFAULT 1, -- goes up when a failed transfer is tried again
  reference TEXT,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_trip_payments_pass ON public.trip_payments(pass_id);
CREATE INDEX IF NOT EXISTS idx_trip_payments_booking ON public.trip_payments(booking_id);
CREATE INDEX IF NOT EXISTS idx_trip_payments_shipper ON public.trip_payments(shipper_id);
CREATE INDEX IF NOT EXISTS idx_trip_payments_open ON public.trip_payments(status) WHERE status IN ('WAITING', 'SENT');

-- p_version is the version of the load the carrier saw. p_rate is set only for an accepted offer.
DROP FUNCTION IF EXISTS public.book_freight(UUID, UUID, NUMERIC);
CREATE OR REPLACE FUNCTION public.book_freight(p_load_id UUID, p_carrier_id UUID, p_tonnes NUMERIC, p_version INTEGER, p_rate NUMERIC DEFAULT NULL)
RETURNS SETOF public.freight_bookings AS $$
DECLARE
  v_load public.freight_loads;
  v_booking public.freight_bookings;
  v_capacity NUMERIC;
  v_in_use NUMERIC;
BEGIN
  -- Locking the load makes simultaneous bookings wait for each other.
  SELECT * INTO v_load FROM public.freight_loads WHERE id = p_load_id FOR UPDATE;
  IF v_load.id IS NULL THEN
    RAISE EXCEPTION 'Load not found' USING ERRCODE = 'BB404';
  END IF;
  IF v_load.shipper_id = p_carrier_id THEN
    RAISE EXCEPTION 'Own load' USING ERRCODE = 'BB403';
  END IF;
  IF v_load.version <> p_version THEN
    RAISE EXCEPTION 'Load was changed' USING ERRCODE = 'BB412';
  END IF;
  IF v_load.ready_date < (NOW() AT TIME ZONE 'Asia/Kolkata')::DATE THEN
    RAISE EXCEPTION 'Ready date has passed' USING ERRCODE = 'BB414';
  END IF;
  IF p_tonnes > v_load.total_tonnes - v_load.booked_tonnes THEN
    RAISE EXCEPTION 'Not enough tonnes left' USING ERRCODE = 'BB409';
  END IF;
  IF v_load.min_tonnes IS NOT NULL AND p_tonnes < LEAST(v_load.min_tonnes, v_load.total_tonnes - v_load.booked_tonnes) THEN
    RAISE EXCEPTION 'Below the smallest booking' USING ERRCODE = 'BB415';
  END IF;

  -- Locking the carrier stops bookings on two different loads from passing its capacity together.
  SELECT max_capacity_tonnes INTO v_capacity FROM public.profiles WHERE id = p_carrier_id FOR NO KEY UPDATE;
  IF v_capacity IS NULL THEN
    RAISE EXCEPTION 'Capacity not set' USING ERRCODE = 'BB410';
  END IF;
  SELECT COALESCE(SUM(tonnes), 0) INTO v_in_use FROM public.freight_bookings
    WHERE carrier_id = p_carrier_id AND status NOT IN ('DELIVERED', 'CANCELLED', 'RELEASED');
  IF v_in_use + p_tonnes > v_capacity THEN
    RAISE EXCEPTION 'Over capacity' USING ERRCODE = 'BB411';
  END IF;

  INSERT INTO public.freight_bookings (
    load_id, shipper_id, shipper_name, shipper_phone, carrier_id, carrier_name, carrier_phone,
    material, pickup, dropoff, ready_date, rate_per_tonne, tonnes,
    pickup_address, pickup_lat, pickup_lng, dropoff_address, dropoff_lat, dropoff_lng, fee_per_tonne, uses_passes
  )
  SELECT v_load.id, v_load.shipper_id, v_load.shipper_name, s.phone, c.id, c.company_name, c.phone,
    v_load.material, v_load.pickup, v_load.dropoff, v_load.ready_date, COALESCE(p_rate, v_load.rate_per_tonne), p_tonnes,
    v_load.pickup_address, v_load.pickup_lat, v_load.pickup_lng, v_load.dropoff_address, v_load.dropoff_lat, v_load.dropoff_lng, v_load.fee_per_tonne, v_load.trip_rules IS NOT NULL
  FROM public.profiles s, public.profiles c
  WHERE s.id = v_load.shipper_id AND c.id = p_carrier_id
  RETURNING * INTO v_booking;

  UPDATE public.freight_loads SET booked_tonnes = booked_tonnes + v_booking.tonnes WHERE id = v_load.id;
  -- Close this carrier's other offer on the load, and everyone's if the load is now full.
  UPDATE public.freight_offers SET status = 'CLOSED'
    WHERE load_id = v_load.id AND status = 'PENDING'
      AND (carrier_id = p_carrier_id OR v_load.booked_tonnes + v_booking.tonnes >= v_load.total_tonnes);
  RETURN NEXT v_booking;
END;
$$ LANGUAGE plpgsql SET search_path = public;

-- The load owner accepts an offer, which books it at the offered price.
CREATE OR REPLACE FUNCTION public.accept_freight_offer(p_offer_id UUID, p_shipper_id UUID)
RETURNS SETOF public.freight_bookings AS $$
DECLARE
  v_offer public.freight_offers;
BEGIN
  IF NOT (SELECT allow_offers FROM public.freight_settings) THEN
    RAISE EXCEPTION 'Offers are off' USING ERRCODE = 'BB423';
  END IF;
  SELECT * INTO v_offer FROM public.freight_offers WHERE id = p_offer_id AND shipper_id = p_shipper_id;
  -- Every function locks the load before its offers, so they cannot block each other.
  PERFORM 1 FROM public.freight_loads WHERE id = v_offer.load_id FOR UPDATE;
  UPDATE public.freight_offers SET status = 'ACCEPTED' WHERE id = v_offer.id AND status = 'PENDING';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Offer is no longer open' USING ERRCODE = 'BB413';
  END IF;
  RETURN QUERY SELECT * FROM public.book_freight(
    v_offer.load_id, v_offer.carrier_id, v_offer.tonnes, v_offer.load_version, v_offer.rate_per_tonne);
END;
$$ LANGUAGE plpgsql SET search_path = public;

-- The load owner edits a load, or removes it when p_fields is null. Only until the first booking,
-- even a cancelled one, so booking records are never lost.
CREATE OR REPLACE FUNCTION public.change_freight(p_load_id UUID, p_shipper_id UUID, p_fields JSONB)
RETURNS SETOF public.freight_loads AS $$
DECLARE
  v_old public.freight_loads;
  v_new public.freight_loads;
  v_moved BOOLEAN;
BEGIN
  IF NOT (SELECT allow_edit FROM public.freight_settings) THEN
    RAISE EXCEPTION 'Editing is off' USING ERRCODE = 'BB423';
  END IF;
  -- The same lock as book_freight, so a booking and an edit cannot cross.
  SELECT * INTO v_old FROM public.freight_loads WHERE id = p_load_id AND shipper_id = p_shipper_id FOR UPDATE;
  IF v_old.id IS NULL THEN
    RAISE EXCEPTION 'Load not found' USING ERRCODE = 'BB404';
  END IF;
  IF EXISTS (SELECT 1 FROM public.freight_bookings WHERE load_id = v_old.id) THEN
    RAISE EXCEPTION 'Load already booked' USING ERRCODE = 'BB409';
  END IF;
  IF p_fields IS NULL THEN
    DELETE FROM public.freight_loads WHERE id = v_old.id;
    RETURN NEXT v_old;
    RETURN;
  END IF;
  v_new := jsonb_populate_record(v_old, p_fields);
  v_moved := (v_new.pickup_lat, v_new.pickup_lng, v_new.dropoff_lat, v_new.dropoff_lng)
    IS DISTINCT FROM (v_old.pickup_lat, v_old.pickup_lng, v_old.dropoff_lat, v_old.dropoff_lng);
  UPDATE public.freight_loads SET
    material = v_new.material, total_tonnes = v_new.total_tonnes, rate_per_tonne = v_new.rate_per_tonne, ready_date = v_new.ready_date, min_tonnes = v_new.min_tonnes, trip_rules = v_new.trip_rules,
    pickup = v_new.pickup, pickup_address = v_new.pickup_address, pickup_lat = v_new.pickup_lat, pickup_lng = v_new.pickup_lng,
    dropoff = v_new.dropoff, dropoff_address = v_new.dropoff_address, dropoff_lat = v_new.dropoff_lat, dropoff_lng = v_new.dropoff_lng,
    road_km = CASE WHEN v_moved THEN NULL ELSE road_km END,
    road_minutes = CASE WHEN v_moved THEN NULL ELSE road_minutes END,
    version = version + 1
    WHERE id = v_old.id RETURNING * INTO v_new;
  UPDATE public.freight_offers SET status = 'CLOSED' WHERE load_id = v_old.id AND status = 'PENDING';
  RETURN NEXT v_new;
END;
$$ LANGUAGE plpgsql SET search_path = public;

-- Cancels a booking and returns its tonnes to the load. p_ready_from is the earliest
-- ready date that may still be cancelled. A booking made by mistake can also be cancelled
-- in its first p_undo_minutes, whatever the ready date, until it is marked ready for pickup.
DROP FUNCTION IF EXISTS public.cancel_freight(UUID, UUID, DATE);
CREATE OR REPLACE FUNCTION public.cancel_freight(p_booking_id UUID, p_carrier_id UUID, p_ready_from DATE, p_undo_minutes INTEGER)
RETURNS SETOF public.freight_bookings AS $$
DECLARE
  v_booking public.freight_bookings;
BEGIN
  UPDATE public.freight_bookings
    SET status = 'CANCELLED', status_times = status_times || jsonb_build_object('CANCELLED', NOW())
    WHERE id = p_booking_id AND carrier_id = p_carrier_id AND status IN ('BOOKED', 'READY')
      AND (ready_date >= p_ready_from OR status = 'BOOKED' AND created_at > NOW() - make_interval(mins => p_undo_minutes))
    RETURNING * INTO v_booking;
  IF v_booking.id IS NULL THEN
    RAISE EXCEPTION 'Booking cannot be cancelled' USING ERRCODE = 'BB409';
  END IF;
  PERFORM public.end_unused_passes(v_booking.id);
  UPDATE public.freight_loads SET booked_tonnes = booked_tonnes - v_booking.tonnes WHERE id = v_booking.load_id;
  RETURN NEXT v_booking;
END;
$$ LANGUAGE plpgsql SET search_path = public;

-- The load owner takes back a booking that was never picked up. Its tonnes return to the load.
CREATE OR REPLACE FUNCTION public.release_freight(p_booking_id UUID, p_shipper_id UUID)
RETURNS SETOF public.freight_bookings AS $$
DECLARE
  v_booking public.freight_bookings;
BEGIN
  UPDATE public.freight_bookings
    SET status = 'RELEASED', status_times = status_times || jsonb_build_object('RELEASED', NOW())
    WHERE id = p_booking_id AND shipper_id = p_shipper_id AND status IN ('BOOKED', 'READY')
      AND (NOW() AT TIME ZONE 'Asia/Kolkata')::DATE >= ready_date + (SELECT release_days FROM public.freight_settings)
    RETURNING * INTO v_booking;
  IF v_booking.id IS NULL THEN
    RAISE EXCEPTION 'Booking cannot be released' USING ERRCODE = 'BB409';
  END IF;
  PERFORM public.end_unused_passes(v_booking.id);
  UPDATE public.freight_loads SET booked_tonnes = booked_tonnes - v_booking.tonnes WHERE id = v_booking.load_id;
  RETURN NEXT v_booking;
END;
$$ LANGUAGE plpgsql SET search_path = public;

-- Records a payment, never more than what is still owed. Freight is owed on the delivered weight once it is known.
CREATE OR REPLACE FUNCTION public.record_freight_payment(p_booking_id UUID, p_shipper_id UUID, p_amount NUMERIC, p_paid_on DATE, p_reference TEXT)
RETURNS SETOF public.freight_payments AS $$
DECLARE
  v_booking public.freight_bookings;
  v_paid NUMERIC;
BEGIN
  SELECT * INTO v_booking FROM public.freight_bookings
    WHERE id = p_booking_id AND shipper_id = p_shipper_id AND status NOT IN ('CANCELLED', 'RELEASED') FOR UPDATE;
  IF v_booking.id IS NULL THEN
    RAISE EXCEPTION 'Booking not found' USING ERRCODE = 'BB404';
  END IF;
  -- With truck passes, only advances are entered by hand, and always with a bank reference.
  IF v_booking.uses_passes AND v_booking.status = 'DELIVERED' THEN
    RAISE EXCEPTION 'Paid automatically' USING ERRCODE = 'BB417';
  END IF;
  IF v_booking.uses_passes AND p_reference IS NULL THEN
    RAISE EXCEPTION 'Bank reference missing' USING ERRCODE = 'BB416';
  END IF;
  SELECT COALESCE(SUM(amount), 0) INTO v_paid FROM public.freight_payments WHERE booking_id = v_booking.id;
  IF v_paid + p_amount > ROUND(COALESCE(v_booking.delivered_tonnes, v_booking.tonnes) * v_booking.rate_per_tonne, 2) THEN
    RAISE EXCEPTION 'More than the balance' USING ERRCODE = 'BB409';
  END IF;
  RETURN QUERY INSERT INTO public.freight_payments (booking_id, shipper_id, carrier_id, kind, amount, paid_on, reference)
    VALUES (v_booking.id, v_booking.shipper_id, v_booking.carrier_id,
      CASE WHEN v_booking.status = 'DELIVERED' THEN 'BALANCE' ELSE 'ADVANCE' END, p_amount, p_paid_on, p_reference)
    RETURNING *;
END;
$$ LANGUAGE plpgsql SET search_path = public;

-- Gives one truck a pass. Locking the booking stops several passes from going over its tonnes together.
CREATE OR REPLACE FUNCTION public.issue_freight_pass(p_booking_id UUID, p_carrier_id UUID, p_truck_id UUID, p_tonnes NUMERIC, p_code TEXT)
RETURNS SETOF public.freight_passes AS $$
DECLARE
  v_booking public.freight_bookings;
  v_truck public.freight_trucks;
  v_used NUMERIC;
  v_pass public.freight_passes;
BEGIN
  SELECT * INTO v_booking FROM public.freight_bookings
    WHERE id = p_booking_id AND carrier_id = p_carrier_id AND uses_passes AND status IN ('BOOKED', 'READY', 'PICKED_UP', 'ON_THE_WAY') FOR UPDATE;
  SELECT * INTO v_truck FROM public.freight_trucks WHERE id = p_truck_id AND carrier_id = p_carrier_id AND active;
  IF v_booking.id IS NULL OR v_truck.id IS NULL THEN
    RAISE EXCEPTION 'Not found' USING ERRCODE = 'BB404';
  END IF;
  SELECT COALESCE(SUM(COALESCE(loaded_tonnes, planned_tonnes)), 0) INTO v_used
    FROM public.freight_passes WHERE booking_id = v_booking.id AND status <> 'CANCELLED' AND result IS DISTINCT FROM 'REJECTED';
  IF p_tonnes > v_truck.max_load_tonnes OR p_tonnes > v_booking.tonnes - v_used THEN
    RAISE EXCEPTION 'Too many tonnes' USING ERRCODE = 'BB409';
  END IF;
  INSERT INTO public.freight_passes (code, booking_id, load_id, shipper_id, carrier_id, truck_id, truck_number, driver_name, planned_tonnes, expires_at)
    SELECT p_code, v_booking.id, v_booking.load_id, v_booking.shipper_id, v_booking.carrier_id, v_truck.id, v_truck.number, v_truck.driver_name, p_tonnes,
      NOW() + make_interval(hours => (l.trip_rules->>'expiry_hours')::INTEGER)
    FROM public.freight_loads l WHERE l.id = v_booking.load_id
    RETURNING * INTO v_pass;
  UPDATE public.freight_bookings SET status = 'READY', status_times = status_times || jsonb_build_object('READY', NOW())
    WHERE id = v_booking.id AND status = 'BOOKED';
  RETURN NEXT v_pass;
END;
$$ LANGUAGE plpgsql SET search_path = public;

-- Ends the unused passes of a booking that is being cancelled or released. Fails if a truck has already used one.
CREATE OR REPLACE FUNCTION public.end_unused_passes(p_booking_id UUID) RETURNS VOID AS $$
BEGIN
  UPDATE public.freight_passes SET status = 'CANCELLED' WHERE booking_id = p_booking_id AND status = 'ISSUED';
  IF EXISTS (SELECT 1 FROM public.freight_passes WHERE booking_id = p_booking_id AND status <> 'CANCELLED') THEN
    RAISE EXCEPTION 'A truck is already on a trip' USING ERRCODE = 'BB409';
  END IF;
END;
$$ LANGUAGE plpgsql SET search_path = public;

-- The transporter has no more trips. The delivered weight is the total of the checked trips.
CREATE OR REPLACE FUNCTION public.finish_freight_passes(p_booking_id UUID, p_carrier_id UUID)
RETURNS SETOF public.freight_bookings AS $$
DECLARE
  v_booking public.freight_bookings;
  v_total NUMERIC;
BEGIN
  SELECT * INTO v_booking FROM public.freight_bookings
    WHERE id = p_booking_id AND carrier_id = p_carrier_id AND uses_passes AND status IN ('PICKED_UP', 'ON_THE_WAY') FOR UPDATE;
  IF v_booking.id IS NULL OR EXISTS (SELECT 1 FROM public.freight_passes WHERE booking_id = p_booking_id
      AND status <> 'CANCELLED' AND (result IS NULL OR result = 'HOLD')) THEN
    RAISE EXCEPTION 'Trips are still open' USING ERRCODE = 'BB409';
  END IF;
  SELECT ROUND(COALESCE(SUM(delivered_tonnes), 0), 2) INTO v_total FROM public.freight_passes
    WHERE booking_id = p_booking_id AND result IN ('CLEAN', 'RELEASED');
  IF v_total <= 0 THEN
    RAISE EXCEPTION 'Nothing delivered' USING ERRCODE = 'BB409';
  END IF;
  RETURN QUERY UPDATE public.freight_bookings SET status = 'DELIVERED', delivered_tonnes = v_total, confirmed_at = NOW(),
    status_times = status_times || jsonb_build_object('DELIVERED', NOW()) WHERE id = v_booking.id RETURNING *;
END;
$$ LANGUAGE plpgsql SET search_path = public;

-- One side approves or declines a manual change. The second approval applies it.
CREATE OR REPLACE FUNCTION public.answer_freight_correction(p_id UUID, p_user_id UUID, p_approve BOOLEAN)
RETURNS SETOF public.freight_corrections AS $$
DECLARE
  v public.freight_corrections;
  v_admin BOOLEAN;
BEGIN
  SELECT * INTO v FROM public.freight_corrections WHERE id = p_id FOR UPDATE;
  SELECT role = 'admin' INTO v_admin FROM public.profiles WHERE id = p_user_id;
  IF v.id IS NULL OR NOT (v_admin OR p_user_id IN (v.shipper_id, v.carrier_id)) THEN
    RAISE EXCEPTION 'Not found' USING ERRCODE = 'BB404';
  END IF;
  -- Whoever asked cannot approve, and each side counts once.
  IF v.status <> 'PENDING' OR p_user_id = v.asked_by OR (p_approve AND CASE WHEN v_admin THEN v.admin_ok WHEN p_user_id = v.shipper_id THEN v.shipper_ok ELSE v.carrier_ok END) THEN
    RAISE EXCEPTION 'Cannot answer' USING ERRCODE = 'BB409';
  END IF;
  IF NOT p_approve THEN
    RETURN QUERY UPDATE public.freight_corrections SET status = 'DECLINED' WHERE id = v.id RETURNING *;
    RETURN;
  END IF;
  UPDATE public.freight_corrections SET admin_ok = admin_ok OR v_admin, shipper_ok = shipper_ok OR p_user_id = shipper_id, carrier_ok = carrier_ok OR p_user_id = carrier_id
    WHERE id = v.id RETURNING * INTO v;
  IF v.admin_ok::INTEGER + v.shipper_ok::INTEGER + v.carrier_ok::INTEGER >= 2 THEN
    UPDATE public.freight_passes SET result = CASE v.action WHEN 'RELEASE' THEN 'RELEASED' ELSE 'REJECTED' END, status = 'DELIVERED',
      delivered_tonnes = COALESCE(v.delivered_tonnes, delivered_tonnes),
      times = CASE WHEN times ? 'DELIVERED' THEN times ELSE times || jsonb_build_object('DELIVERED', NOW()) END
      WHERE id = v.pass_id AND settled_at IS NULL AND (result = 'HOLD' OR result IS NULL AND status IN ('ON_THE_WAY', 'DELIVERED'))
        AND (v.action = 'REJECT' OR v.delivered_tonnes IS NOT NULL OR delivered_tonnes IS NOT NULL);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'The trip has changed' USING ERRCODE = 'BB409';
    END IF;
    UPDATE public.freight_corrections SET status = 'APPROVED' WHERE id = v.id RETURNING * INTO v;
  END IF;
  RETURN NEXT v;
END;
$$ LANGUAGE plpgsql SET search_path = public;

-- Saves the payments of one trip, once. Locking the booking stops two trips from using the same advance.
CREATE OR REPLACE FUNCTION public.use_pay_account(p_account_id UUID, p_owner_id UUID)
RETURNS SETOF public.pay_accounts AS $$
DECLARE
  v_account public.pay_accounts;
BEGIN
  SELECT * INTO v_account FROM public.pay_accounts WHERE id = p_account_id AND owner_id = p_owner_id;
  IF v_account.id IS NULL THEN
    RAISE EXCEPTION 'Account not found' USING ERRCODE = 'BB404';
  END IF;
  -- Locking all accounts of the payee makes simultaneous choices wait for each other.
  PERFORM 1 FROM public.pay_accounts WHERE payee_id = v_account.payee_id ORDER BY id FOR UPDATE;
  UPDATE public.pay_accounts SET is_primary = FALSE WHERE payee_id = v_account.payee_id AND is_primary AND id <> p_account_id;
  UPDATE public.pay_accounts SET is_primary = TRUE WHERE id = p_account_id AND status = 'VERIFIED' RETURNING * INTO v_account;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Account is not verified' USING ERRCODE = 'BB409';
  END IF;
  RETURN NEXT v_account;
END;
$$ LANGUAGE plpgsql SET search_path = public;

CREATE OR REPLACE FUNCTION public.settle_freight_pass(p_pass_id UUID, p_lines JSONB, p_due_on DATE)
RETURNS SETOF public.trip_payments AS $$
DECLARE
  v_pass public.freight_passes;
  v_line public.trip_payments;
  v_advance NUMERIC;
BEGIN
  SELECT * INTO v_pass FROM public.freight_passes WHERE id = p_pass_id;
  PERFORM 1 FROM public.freight_bookings WHERE id = v_pass.booking_id FOR UPDATE;
  UPDATE public.freight_passes SET settled_at = NOW()
    WHERE id = p_pass_id AND settled_at IS NULL AND status = 'DELIVERED' AND result IN ('CLEAN', 'RELEASED');
  IF NOT FOUND THEN
    RETURN;
  END IF;
  FOR v_line IN SELECT * FROM jsonb_populate_recordset(NULL::public.trip_payments, p_lines) LOOP
    v_advance := 0;
    IF v_line.payee_kind = 'TRANSPORTER' THEN
      -- Only advances the transporter has confirmed.
      SELECT COALESCE(SUM(amount), 0) INTO v_advance FROM public.freight_payments WHERE booking_id = v_pass.booking_id AND received_at IS NOT NULL;
      SELECT LEAST(v_line.net, GREATEST(0, v_advance - COALESCE(SUM(advance), 0))) INTO v_advance FROM public.trip_payments WHERE booking_id = v_pass.booking_id;
    END IF;
    RETURN QUERY INSERT INTO public.trip_payments
      (id, pass_id, booking_id, shipper_id, payee_kind, payee_id, payee_name, tonnes, rate, gross, shortage, penalty, tds, advance, net, due_on, status, paid_at)
      VALUES (v_pass.id || '-' || v_line.payee_id, v_pass.id, v_pass.booking_id, v_pass.shipper_id, v_line.payee_kind, v_line.payee_id, v_line.payee_name,
        v_line.tonnes, v_line.rate, v_line.gross, v_line.shortage, v_line.penalty, v_line.tds, v_advance, v_line.net - v_advance, p_due_on,
        CASE WHEN v_line.net - v_advance = 0 THEN 'PAID' ELSE 'WAITING' END, CASE WHEN v_line.net - v_advance = 0 THEN NOW() END)
      RETURNING *;
  END LOOP;
END;
$$ LANGUAGE plpgsql SET search_path = public;

-- Totals of the truck trips in each booking of one company. A big booking can have thousands of trips.
CREATE OR REPLACE FUNCTION public.freight_pass_totals(p_company_id UUID)
RETURNS TABLE (booking_id UUID, trips BIGINT, open_trips BIGINT, on_hold BIGINT, used_tonnes NUMERIC, delivered_tonnes NUMERIC, paid NUMERIC, unpaid NUMERIC, advance_used NUMERIC) AS $$
  SELECT p.booking_id, COUNT(*), COUNT(*) FILTER (WHERE p.result IS NULL), COUNT(*) FILTER (WHERE p.result = 'HOLD'),
    COALESCE(SUM(COALESCE(p.loaded_tonnes, p.planned_tonnes)) FILTER (WHERE p.result IS DISTINCT FROM 'REJECTED'), 0),
    COALESCE(SUM(p.delivered_tonnes) FILTER (WHERE p.result IN ('CLEAN', 'RELEASED')), 0),
    COALESCE(SUM(t.net) FILTER (WHERE t.status = 'PAID'), 0), COALESCE(SUM(t.net) FILTER (WHERE t.status <> 'PAID'), 0), COALESCE(SUM(t.advance), 0)
  FROM public.freight_passes p LEFT JOIN public.trip_payments t ON t.pass_id = p.id AND t.payee_kind = 'TRANSPORTER'
  WHERE p.status <> 'CANCELLED' AND p_company_id IN (p.shipper_id, p.carrier_id)
  GROUP BY p.booking_id;
$$ LANGUAGE sql STABLE SET search_path = public;

-- Approved transporters with a saved route that matches a load.
CREATE OR REPLACE FUNCTION public.freight_route_matches(p_pickup TEXT, p_dropoff TEXT)
RETURNS TABLE (carrier_id UUID) AS $$
  SELECT DISTINCT r.carrier_id FROM public.freight_routes r JOIN public.profiles p ON p.id = r.carrier_id
  WHERE p.verified AND strpos(LOWER(p_pickup), LOWER(r.pickup)) > 0 AND strpos(LOWER(p_dropoff), LOWER(r.dropoff)) > 0;
$$ LANGUAGE sql STABLE SET search_path = public;

-- BB Wheels fees on confirmed deliveries, before GST.
CREATE OR REPLACE FUNCTION public.freight_fee_totals()
RETURNS TABLE (collected NUMERIC, unpaid NUMERIC) AS $$
  SELECT COALESCE(SUM(f.amount) FILTER (WHERE f.paid), 0), COALESCE(SUM(f.amount) FILTER (WHERE NOT f.paid), 0)
  FROM (
    SELECT ROUND(b.delivered_tonnes * b.fee_per_tonne, 2) AS amount,
      EXISTS (SELECT 1 FROM public.freight_fee_orders o WHERE o.booking_id = b.id AND o.status = 'PAID') AS paid
    FROM public.freight_bookings b WHERE b.confirmed_at IS NOT NULL
  ) f;
$$ LANGUAGE sql STABLE SET search_path = public;

CREATE OR REPLACE FUNCTION public.freight_rating_totals(p_ids UUID[])
RETURNS TABLE (rated_id UUID, average NUMERIC, count BIGINT) AS $$
  SELECT r.rated_id, ROUND(AVG(r.stars), 1), COUNT(*) FROM public.freight_ratings r WHERE r.rated_id = ANY(p_ids) GROUP BY r.rated_id;
$$ LANGUAGE sql STABLE SET search_path = public;
CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON public.notifications(user_id, is_read);