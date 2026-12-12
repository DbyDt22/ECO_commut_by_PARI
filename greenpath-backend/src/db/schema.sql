-- GreenPath database schema
-- Run with: npm run db:migrate

-- citext gives case-insensitive text, so emails compare the same
-- regardless of capitalisation and the UNIQUE constraint below works
-- even if someone registers "Alex@" and later "alex@".
CREATE EXTENSION IF NOT EXISTS citext;

CREATE TABLE IF NOT EXISTS users (
  id             uuid         PRIMARY KEY,
  full_name      text         NOT NULL,
  email          citext       UNIQUE NOT NULL,
  password_hash  text         NOT NULL,
  phone          text         NOT NULL DEFAULT '',
  company        text         NOT NULL DEFAULT '',
  email_verified boolean      NOT NULL DEFAULT false,
  created_at     timestamptz  NOT NULL DEFAULT now()
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS phone   text NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS company text NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS otp_requests (
  id          uuid         PRIMARY KEY,
  email       citext       NOT NULL,
  code_hash   text         NOT NULL,
  expires_at  timestamptz  NOT NULL,
  attempts    integer      NOT NULL DEFAULT 0,
  consumed_at timestamptz,
  created_at  timestamptz  NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS otp_requests_email_created_idx
  ON otp_requests (email, created_at DESC);

CREATE TABLE IF NOT EXISTS password_reset_requests (
  id          uuid         PRIMARY KEY,
  email       citext       NOT NULL,
  code_hash   text         NOT NULL,
  expires_at  timestamptz  NOT NULL,
  attempts    integer      NOT NULL DEFAULT 0,
  consumed_at timestamptz,
  created_at  timestamptz  NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS password_reset_requests_email_created_idx
  ON password_reset_requests (email, created_at DESC);

CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE IF NOT EXISTS road_nodes (
  id   bigint    PRIMARY KEY,
  lat  double precision NOT NULL,
  lng  double precision NOT NULL,
  geog geography(Point, 4326) NOT NULL
);

CREATE INDEX IF NOT EXISTS road_nodes_geog_idx
  ON road_nodes USING GIST (geog);

CREATE TABLE IF NOT EXISTS road_edges (
  id               bigint  GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  from_node        bigint  NOT NULL REFERENCES road_nodes (id),
  to_node          bigint  NOT NULL REFERENCES road_nodes (id),
  distance_meters  double precision NOT NULL,
  time_seconds     double precision NOT NULL
);

CREATE INDEX IF NOT EXISTS road_edges_from_node_idx
  ON road_edges (from_node);

ALTER TABLE users ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'rider';
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IN ('rider', 'driver', 'admin'));

CREATE TABLE IF NOT EXISTS vehicles (
  id          uuid         PRIMARY KEY,
  driver_id   uuid         NOT NULL REFERENCES users (id),
  plate       text         NOT NULL,
  model       text         NOT NULL DEFAULT '',
  capacity    integer      NOT NULL,
  is_active   boolean      NOT NULL DEFAULT true,
  created_at  timestamptz  NOT NULL DEFAULT now(),
  CHECK (capacity > 0)
);

CREATE INDEX IF NOT EXISTS vehicles_driver_idx ON vehicles (driver_id);

CREATE TABLE IF NOT EXISTS trips (
  id                 uuid         PRIMARY KEY,
  driver_id          uuid         NOT NULL REFERENCES users (id),
  vehicle_id         uuid         NOT NULL REFERENCES vehicles (id),
  origin_lat         double precision NOT NULL,
  origin_lng         double precision NOT NULL,
  destination_lat    double precision NOT NULL,
  destination_lng    double precision NOT NULL,
  departure_time     timestamptz  NOT NULL,
  seat_capacity      integer      NOT NULL,
  seats_booked       integer      NOT NULL DEFAULT 0,
  women_only         boolean      NOT NULL DEFAULT false,
  status             text         NOT NULL DEFAULT 'scheduled',
  created_at         timestamptz  NOT NULL DEFAULT now(),
  CHECK (seat_capacity > 0),
  CHECK (seats_booked >= 0),
  CHECK (status IN ('scheduled', 'in_progress', 'completed', 'cancelled'))
);

CREATE INDEX IF NOT EXISTS trips_departure_idx ON trips (departure_time);
CREATE INDEX IF NOT EXISTS trips_driver_idx ON trips (driver_id);

CREATE TABLE IF NOT EXISTS bookings (
  id          uuid         PRIMARY KEY,
  trip_id     uuid         NOT NULL REFERENCES trips (id),
  rider_id    uuid         NOT NULL REFERENCES users (id),
  seat_number integer,
  status      text         NOT NULL DEFAULT 'confirmed',
  created_at  timestamptz  NOT NULL DEFAULT now(),
  CHECK (status IN ('confirmed', 'waitlisted', 'cancelled'))
);

CREATE UNIQUE INDEX IF NOT EXISTS bookings_trip_rider_active_idx
  ON bookings (trip_id, rider_id)
  WHERE status != 'cancelled';

CREATE INDEX IF NOT EXISTS bookings_trip_idx ON bookings (trip_id);
CREATE INDEX IF NOT EXISTS bookings_rider_idx ON bookings (rider_id);

-- Clean up an abandoned Step 5 attempt (a separate trip_stops table was
-- created and discarded in favor of the jsonb stops column below).
DROP TABLE IF EXISTS trip_stops;

-- Module 2 Step 5: wiring M1's computeRoute() and route-matching/stop-
-- ordering into real trips and bookings.
ALTER TABLE trips ADD COLUMN IF NOT EXISTS route_distance_meters double precision;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS route_time_seconds double precision;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS stops jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE bookings ADD COLUMN IF NOT EXISTS pickup_lat double precision;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS pickup_lng double precision;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS dropoff_lat double precision;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS dropoff_lng double precision;

-- Geocode cache: avoids repeat Nominatim calls for the same query.
-- 'kind' is 'forward' or 'reverse'; 'query_key' is the normalised
-- search text (forward) or "lat,lng" rounded to 5 decimals (reverse).
CREATE TABLE IF NOT EXISTS geocode_cache (
  id         uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
  kind       text         NOT NULL CHECK (kind IN ('forward', 'reverse')),
  query_key  text         NOT NULL,
  results    jsonb        NOT NULL,
  created_at timestamptz  NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS geocode_cache_kind_query_idx
  ON geocode_cache (kind, query_key);

-- =====================================================================
-- Module 4: Safety Layer + Real-time Tracking
-- =====================================================================

-- Trip lifecycle timestamps + the planned route polyline the anomaly
-- detector measures against. route_path is filled when the driver starts
-- the trip (computeRoute() leg by leg over the trip's stops, at that
-- moment), so it reflects every custom pickup/dropoff booked up to then.
ALTER TABLE trips ADD COLUMN IF NOT EXISTS route_path   jsonb;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS started_at   timestamptz;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS completed_at timestamptz;

-- Every accepted GPS ping from a driver during an in-progress trip.
-- Append-only. deviation_meters is the detector's point-to-route distance
-- at the moment the ping arrived (null if the trip had no route_path).
CREATE TABLE IF NOT EXISTS trip_locations (
  id                bigserial    PRIMARY KEY,
  trip_id           uuid         NOT NULL REFERENCES trips (id),
  lat               double precision NOT NULL,
  lng               double precision NOT NULL,
  speed_mps         double precision,
  heading_deg       double precision,
  deviation_meters  double precision,
  recorded_at       timestamptz  NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS trip_locations_trip_time_idx
  ON trip_locations (trip_id, recorded_at DESC);

-- Safety alerts. level follows the detector's escalation ladder
-- (warning -> admin_alert -> sos). source says whether the detector
-- raised it automatically or a person pressed the SOS button. trip_id is
-- nullable so a manual SOS still works when the user isn't on a trip.
CREATE TABLE IF NOT EXISTS safety_alerts (
  id                uuid         PRIMARY KEY,
  trip_id           uuid         REFERENCES trips (id),
  raised_by         uuid         REFERENCES users (id),
  level             text         NOT NULL,
  source            text         NOT NULL,
  status            text         NOT NULL DEFAULT 'open',
  lat               double precision,
  lng               double precision,
  deviation_meters  double precision,
  message           text         NOT NULL DEFAULT '',
  created_at        timestamptz  NOT NULL DEFAULT now(),
  acknowledged_at   timestamptz,
  acknowledged_by   uuid         REFERENCES users (id),
  resolved_at       timestamptz,
  resolved_by       uuid         REFERENCES users (id),
  CHECK (level IN ('warning', 'admin_alert', 'sos')),
  CHECK (source IN ('detector', 'manual')),
  CHECK (status IN ('open', 'acknowledged', 'resolved'))
);

CREATE INDEX IF NOT EXISTS safety_alerts_status_idx ON safety_alerts (status, created_at DESC);
CREATE INDEX IF NOT EXISTS safety_alerts_trip_idx   ON safety_alerts (trip_id);

-- People to notify when this user's SOS fires (manual or automatic).
-- Capped at 3 per user in the service layer.
CREATE TABLE IF NOT EXISTS emergency_contacts (
  id          uuid         PRIMARY KEY,
  user_id     uuid         NOT NULL REFERENCES users (id),
  name        text         NOT NULL,
  phone       text         NOT NULL DEFAULT '',
  email       text         NOT NULL DEFAULT '',
  created_at  timestamptz  NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS emergency_contacts_user_idx ON emergency_contacts (user_id);

-- =====================================================================
-- Travel mode: every employee can be a passenger AND a driver. The
-- old sign-up "role" now only distinguishes admins; preferred_mode is
-- just the Home screen's default view (Passenger / Driver), chosen on the
-- first-launch "How are you travelling?" sheet and changeable anytime.
-- NULL = not chosen yet -> the app shows the sheet.
-- =====================================================================
ALTER TABLE users ADD COLUMN IF NOT EXISTS preferred_mode text
  CHECK (preferred_mode IN ('passenger', 'driver'));

-- =====================================================================
-- Ride type: after choosing Passenger, the app asks "Carpool or Shuttle?"
-- (same sheet design). Like preferred_mode, it's only a default: it
-- pre-selects the Carpool | Shuttle switch on Find a Ride, which filters
-- search results. NULL = not chosen yet -> the app shows the sheet.
-- A "shuttle" is any trip whose vehicle offers 8+ seats (see
-- SHUTTLE_MIN_SEATS in trips-service.ts); smaller ones are carpools.
-- =====================================================================
ALTER TABLE users ADD COLUMN IF NOT EXISTS preferred_ride_type text
  CHECK (preferred_ride_type IN ('carpool', 'shuttle'));

-- =====================================================================
-- Module 3: Wallet (append-only ledger)
-- =====================================================================
-- Every money movement is one row; a balance is SUM(amount_cents). Rows
-- are never edited or deleted (enforced by the trigger below), so the
-- history is a complete audit trail. Amounts are in LKR cents.
--   topup            + demo self top-up (no real payment gateway)
--   employer_credit  + admin-issued commute allowance
--   ride_fare        - a passenger's share of a completed trip's fuel cost
--   ride_earning     + the driver being reimbursed that share
CREATE TABLE IF NOT EXISTS wallet_ledger (
  id            uuid         PRIMARY KEY,
  user_id       uuid         NOT NULL REFERENCES users (id),
  amount_cents  bigint       NOT NULL,
  kind          text         NOT NULL,
  trip_id       uuid         REFERENCES trips (id),
  booking_id    uuid         REFERENCES bookings (id),
  created_by    uuid         REFERENCES users (id),
  note          text         NOT NULL DEFAULT '',
  created_at    timestamptz  NOT NULL DEFAULT now(),
  CHECK (kind IN ('topup', 'employer_credit', 'ride_fare', 'ride_earning')),
  CHECK (amount_cents <> 0),
  -- money in must be positive, money out negative
  CHECK ((kind = 'ride_fare') = (amount_cents < 0))
);

CREATE INDEX IF NOT EXISTS wallet_ledger_user_time_idx ON wallet_ledger (user_id, created_at DESC);

-- At most one fare and one driver earning per booking: settling a trip
-- twice (retry, crash, double click) can never charge anyone twice.
CREATE UNIQUE INDEX IF NOT EXISTS wallet_ledger_booking_kind_uniq
  ON wallet_ledger (booking_id, kind) WHERE booking_id IS NOT NULL;

-- Append-only: UPDATE and DELETE are refused. The only escape hatch is a
-- transaction-local setting used by the dev-only demo cleanup script
-- (scripts/seed-demo.ts --clear); the app itself never sets it.
CREATE OR REPLACE FUNCTION wallet_ledger_append_only() RETURNS trigger AS $$
BEGIN
  IF current_setting('greenpath.allow_ledger_purge', true) = 'on' AND TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'wallet_ledger is append-only (% refused)', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS wallet_ledger_append_only_trg ON wallet_ledger;
CREATE TRIGGER wallet_ledger_append_only_trg
  BEFORE UPDATE OR DELETE ON wallet_ledger
  FOR EACH ROW EXECUTE FUNCTION wallet_ledger_append_only();

-- When a completed trip's fares were charged, and the total.
-- Trips that were ALREADY completed before the wallet existed are marked
-- settled with fare_total_cents NULL ("pre-wallet, never charged"), so the
-- settlement sweep doesn't retroactively bill old rides. The DO block only
-- does this the first time (when the column is being added).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'trips' AND column_name = 'fare_settled_at'
  ) THEN
    ALTER TABLE trips ADD COLUMN fare_settled_at timestamptz;
    UPDATE trips SET fare_settled_at = coalesce(completed_at, now()) WHERE status = 'completed';
  END IF;
END
$$;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS fare_total_cents bigint;

-- =====================================================================
-- Module 4 (completion): safety preferences, more detector kinds,
-- trip-end detection, PostGIS geometry for tracking data.
-- =====================================================================

-- Per-user safety settings (the proposal's safety_preferences table).
--  women_only_status: access to women-only rides. The employee requests
--    it in the app ('pending'); a company admin confirms it ('approved')
--    or not ('rejected'). Only 'approved' users can offer or book
--    women-only trips, and only they see women-only trips in search.
--  prefer_women_only: only show me women-only trips (approved users).
--  share_trips_with_contacts: email my emergency contacts when my ride
--    starts and when it ends.
CREATE TABLE IF NOT EXISTS safety_preferences (
  user_id                   uuid         PRIMARY KEY REFERENCES users (id),
  women_only_status         text         NOT NULL DEFAULT 'none'
    CHECK (women_only_status IN ('none', 'pending', 'approved', 'rejected')),
  women_only_requested_at   timestamptz,
  women_only_decided_at     timestamptz,
  women_only_decided_by     uuid         REFERENCES users (id),
  prefer_women_only         boolean      NOT NULL DEFAULT false,
  share_trips_with_contacts boolean      NOT NULL DEFAULT false,
  updated_at                timestamptz  NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS safety_preferences_women_only_idx
  ON safety_preferences (women_only_status);

-- What kind of anomaly an alert is (the proposal's anomaly_log):
--  off_route    vehicle away from the planned route (escalation ladder)
--  manual       a person pressed SOS
--  stall        vehicle stopped away from any stop for too long
--  signal_lost  the driver's phone stopped sending positions mid-trip
--  overdue      trip running far longer than its route should take
ALTER TABLE safety_alerts ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'off_route';
UPDATE safety_alerts SET kind = 'manual' WHERE source = 'manual' AND kind = 'off_route';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'safety_alerts_kind_check') THEN
    ALTER TABLE safety_alerts ADD CONSTRAINT safety_alerts_kind_check
      CHECK (kind IN ('off_route', 'manual', 'stall', 'signal_lost', 'overdue'));
  END IF;
END
$$;
CREATE INDEX IF NOT EXISTS safety_alerts_trip_kind_idx ON safety_alerts (trip_id, kind, created_at DESC);

-- Trip-end detection: when the vehicle first reached the destination.
ALTER TABLE trips ADD COLUMN IF NOT EXISTS arrived_at timestamptz;
-- Set when the server completed the trip itself (driver arrived but
-- never pressed Complete).
ALTER TABLE trips ADD COLUMN IF NOT EXISTS auto_completed boolean NOT NULL DEFAULT false;

-- PostGIS copies of the tracking geometry (the proposal's tracking_points
-- and route_boundaries). The detector itself runs in TypeScript; these
-- columns give spatial indexes, ST_Distance validation and spatial
-- queries (e.g. "pings within 300 m of this point") for the admin side.
ALTER TABLE trip_locations ADD COLUMN IF NOT EXISTS geom geography(Point, 4326)
  GENERATED ALWAYS AS (ST_SetSRID(ST_MakePoint(lng, lat), 4326)::geography) STORED;
CREATE INDEX IF NOT EXISTS trip_locations_geom_idx ON trip_locations USING GIST (geom);

ALTER TABLE trips ADD COLUMN IF NOT EXISTS route_geom geography(LineString, 4326);
CREATE INDEX IF NOT EXISTS trips_route_geom_idx ON trips USING GIST (route_geom);

-- =====================================================================
-- Admin: activity log + database monitoring
-- =====================================================================

-- Who did what, when. Written automatically for every API request that
-- changes data (src/admin/activity-log.ts), for detector/system events,
-- and for every admin edit in the Database browser (with before/after
-- values). Request bodies and passwords are never stored.
CREATE TABLE IF NOT EXISTS activity_log (
  id           bigserial    PRIMARY KEY,
  at           timestamptz  NOT NULL DEFAULT now(),
  actor_id     uuid         REFERENCES users (id) ON DELETE SET NULL,
  actor_role   text,
  action       text         NOT NULL,           -- e.g. 'booking.create', 'admin.db.update'
  outcome      text         NOT NULL DEFAULT 'ok' CHECK (outcome IN ('ok', 'failed')),
  status_code  integer,
  entity_type  text,                            -- e.g. 'trip', 'users'
  entity_id    text,
  summary      text         NOT NULL DEFAULT '',
  details      jsonb        NOT NULL DEFAULT '{}'::jsonb,
  ip           text
);

CREATE INDEX IF NOT EXISTS activity_log_at_idx ON activity_log (at DESC);
CREATE INDEX IF NOT EXISTS activity_log_action_idx ON activity_log (action, at DESC);
CREATE INDEX IF NOT EXISTS activity_log_actor_idx ON activity_log (actor_id, at DESC);
CREATE INDEX IF NOT EXISTS activity_log_entity_idx ON activity_log (entity_type, entity_id);

-- Hourly snapshots of the database size, for the "size over time" chart.
CREATE TABLE IF NOT EXISTS db_size_snapshots (
  at              timestamptz PRIMARY KEY DEFAULT now(),
  database_bytes  bigint      NOT NULL,
  total_rows      bigint      NOT NULL,
  connections     integer     NOT NULL
);

-- =====================================================================
-- Module 3: carbon (CO2e per trip, CO2e avoided, GRI Scope 3 Cat. 7)
-- =====================================================================

-- What the vehicle burns and how big it is, so the right emission factor
-- is used. 'unknown' / 'auto' (decide from seats) keep every vehicle
-- registered before this working.
ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS fuel_type text NOT NULL DEFAULT 'unknown';
ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS vehicle_class text NOT NULL DEFAULT 'auto';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'vehicles_fuel_type_check') THEN
    ALTER TABLE vehicles ADD CONSTRAINT vehicles_fuel_type_check
      CHECK (fuel_type IN ('petrol', 'diesel', 'hybrid', 'electric', 'unknown'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'vehicles_vehicle_class_check') THEN
    ALTER TABLE vehicles ADD CONSTRAINT vehicles_vehicle_class_check
      CHECK (vehicle_class IN ('auto', 'car_small', 'car_medium', 'car_large', 'van', 'bus_small', 'bus'));
  END IF;
END
$$;

-- Emission factors, kg CO2e per vehicle-km. One set per reporting year
-- (a trip uses the newest set whose year is not after the trip's year).
-- Seeded below with the UK Government (DESNZ, formerly DEFRA) 2026
-- conversion factors; electric vehicles use DESNZ energy use (kWh/km) x
-- the Sri Lankan grid factor instead of the UK grid; buses use New
-- Zealand MfE per-vehicle-km factors because DESNZ publishes buses only
-- per passenger-km. Admins can edit these (Database -> Emission factors);
-- the seed never overwrites an edited row.
CREATE TABLE IF NOT EXISTS emission_factors (
  id             uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  factor_set     text          NOT NULL,
  year           integer       NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  vehicle_class  text          NOT NULL
    CHECK (vehicle_class IN ('car_small', 'car_medium', 'car_large', 'car_average', 'van', 'bus_small', 'bus')),
  fuel_type      text          NOT NULL CHECK (fuel_type IN ('petrol', 'diesel', 'hybrid', 'electric', 'unknown')),
  kg_co2e_per_km numeric(10,5) NOT NULL CHECK (kg_co2e_per_km >= 0 AND kg_co2e_per_km < 10),
  source         text          NOT NULL,
  source_url     text          NOT NULL DEFAULT '',
  notes          text          NOT NULL DEFAULT '',
  is_local       boolean       NOT NULL DEFAULT false,
  updated_at     timestamptz   NOT NULL DEFAULT now(),
  UNIQUE (year, vehicle_class, fuel_type)
);

INSERT INTO emission_factors (factor_set, year, vehicle_class, fuel_type, kg_co2e_per_km, source, source_url, notes, is_local) VALUES
  ('DESNZ 2026', 2026, 'car_small',   'petrol',  0.14257, 'DESNZ GHG conversion factors 2026, Passenger vehicles: Cars (by size), Small car', 'https://www.gov.uk/government/collections/government-conversion-factors-for-company-reporting', 'Tank-to-wheel, CO2e (AR5 GWP100).', false),
  ('DESNZ 2026', 2026, 'car_small',   'diesel',  0.14327, 'DESNZ GHG conversion factors 2026, Passenger vehicles: Cars (by size), Small car', 'https://www.gov.uk/government/collections/government-conversion-factors-for-company-reporting', 'Tank-to-wheel, CO2e (AR5 GWP100).', false),
  ('DESNZ 2026', 2026, 'car_small',   'hybrid',  0.11380, 'DESNZ GHG conversion factors 2026, Passenger vehicles: Cars (by size), Small car', 'https://www.gov.uk/government/collections/government-conversion-factors-for-company-reporting', 'Tank-to-wheel, CO2e (AR5 GWP100).', false),
  ('DESNZ 2026', 2026, 'car_medium',  'petrol',  0.17411, 'DESNZ GHG conversion factors 2026, Passenger vehicles: Cars (by size), Medium car', 'https://www.gov.uk/government/collections/government-conversion-factors-for-company-reporting', 'Tank-to-wheel, CO2e (AR5 GWP100).', false),
  ('DESNZ 2026', 2026, 'car_medium',  'diesel',  0.17209, 'DESNZ GHG conversion factors 2026, Passenger vehicles: Cars (by size), Medium car', 'https://www.gov.uk/government/collections/government-conversion-factors-for-company-reporting', 'Tank-to-wheel, CO2e (AR5 GWP100).', false),
  ('DESNZ 2026', 2026, 'car_medium',  'hybrid',  0.11678, 'DESNZ GHG conversion factors 2026, Passenger vehicles: Cars (by size), Medium car', 'https://www.gov.uk/government/collections/government-conversion-factors-for-company-reporting', 'Tank-to-wheel, CO2e (AR5 GWP100).', false),
  ('DESNZ 2026', 2026, 'car_large',   'petrol',  0.26606, 'DESNZ GHG conversion factors 2026, Passenger vehicles: Cars (by size), Large car', 'https://www.gov.uk/government/collections/government-conversion-factors-for-company-reporting', 'Tank-to-wheel, CO2e (AR5 GWP100).', false),
  ('DESNZ 2026', 2026, 'car_large',   'diesel',  0.20905, 'DESNZ GHG conversion factors 2026, Passenger vehicles: Cars (by size), Large car', 'https://www.gov.uk/government/collections/government-conversion-factors-for-company-reporting', 'Tank-to-wheel, CO2e (AR5 GWP100).', false),
  ('DESNZ 2026', 2026, 'car_large',   'hybrid',  0.15846, 'DESNZ GHG conversion factors 2026, Passenger vehicles: Cars (by size), Large car', 'https://www.gov.uk/government/collections/government-conversion-factors-for-company-reporting', 'Tank-to-wheel, CO2e (AR5 GWP100).', false),
  ('DESNZ 2026', 2026, 'car_average', 'petrol',  0.16152, 'DESNZ GHG conversion factors 2026, Passenger vehicles: Cars (by size), Average car', 'https://www.gov.uk/government/collections/government-conversion-factors-for-company-reporting', 'Tank-to-wheel, CO2e (AR5 GWP100).', false),
  ('DESNZ 2026', 2026, 'car_average', 'diesel',  0.17265, 'DESNZ GHG conversion factors 2026, Passenger vehicles: Cars (by size), Average car', 'https://www.gov.uk/government/collections/government-conversion-factors-for-company-reporting', 'Tank-to-wheel, CO2e (AR5 GWP100).', false),
  ('DESNZ 2026', 2026, 'car_average', 'hybrid',  0.12961, 'DESNZ GHG conversion factors 2026, Passenger vehicles: Cars (by size), Average car', 'https://www.gov.uk/government/collections/government-conversion-factors-for-company-reporting', 'Tank-to-wheel, CO2e (AR5 GWP100).', false),
  ('DESNZ 2026', 2026, 'car_average', 'unknown', 0.16591, 'DESNZ GHG conversion factors 2026, Passenger vehicles: Cars (by size), Average car, Unknown fuel', 'https://www.gov.uk/government/collections/government-conversion-factors-for-company-reporting', 'Also the solo-commute baseline (each passenger driving alone).', false),
  ('DESNZ 2026', 2026, 'van',         'diesel',  0.28046, 'DESNZ GHG conversion factors 2026, Delivery vehicles: Vans, Class III (1.74 to 3.5 t), Diesel', 'https://www.gov.uk/government/collections/government-conversion-factors-for-company-reporting', 'Used for 8-15 seat vans / minibuses (e.g. Toyota HiAce).', false),
  ('DESNZ 2026 + SLSEA grid', 2026, 'car_small',   'electric', 0.07951, 'DESNZ 2026 SECR energy use, BEV Small car (0.18744 kWh/km) x Sri Lanka grid 0.4242 kg CO2/kWh (SLSEA Energy Balance 2023)', 'https://www.energy.gov.lk/en/energy-balance', 'Local factor: the UK factor assumes UK electricity; charging in Sri Lanka uses the Sri Lankan grid.', true),
  ('DESNZ 2026 + SLSEA grid', 2026, 'car_medium',  'electric', 0.08239, 'DESNZ 2026 SECR energy use, BEV Medium car (0.19422 kWh/km) x Sri Lanka grid 0.4242 kg CO2/kWh (SLSEA Energy Balance 2023)', 'https://www.energy.gov.lk/en/energy-balance', 'Local factor: the UK factor assumes UK electricity; charging in Sri Lanka uses the Sri Lankan grid.', true),
  ('DESNZ 2026 + SLSEA grid', 2026, 'car_large',   'electric', 0.08959, 'DESNZ 2026 SECR energy use, BEV Large car (0.21119 kWh/km) x Sri Lanka grid 0.4242 kg CO2/kWh (SLSEA Energy Balance 2023)', 'https://www.energy.gov.lk/en/energy-balance', 'Local factor: the UK factor assumes UK electricity; charging in Sri Lanka uses the Sri Lankan grid.', true),
  ('DESNZ 2026 + SLSEA grid', 2026, 'car_average', 'electric', 0.08636, 'DESNZ 2026 SECR energy use, BEV Average car (0.20358 kWh/km) x Sri Lanka grid 0.4242 kg CO2/kWh (SLSEA Energy Balance 2023)', 'https://www.energy.gov.lk/en/energy-balance', 'Local factor: the UK factor assumes UK electricity; charging in Sri Lanka uses the Sri Lankan grid.', true),
  ('DESNZ 2026 + SLSEA grid', 2026, 'van',         'electric', 0.14614, 'DESNZ 2026 SECR energy use, BEV Van Class III (0.34451 kWh/km) x Sri Lanka grid 0.4242 kg CO2/kWh (SLSEA Energy Balance 2023)', 'https://www.energy.gov.lk/en/energy-balance', 'Local factor: the UK factor assumes UK electricity; charging in Sri Lanka uses the Sri Lankan grid.', true),
  ('NZ MfE', 2026, 'bus_small', 'diesel', 0.56687, 'NZ Ministry for the Environment, Measuring emissions guide (2023 factors): Diesel bus under 7.5 t', 'https://environment.govt.nz/publications/measuring-emissions-a-guide-for-organisations/', 'DESNZ has no per-vehicle-km bus factor (buses are per passenger-km only).', false),
  ('NZ MfE', 2026, 'bus',       'diesel', 0.77954, 'NZ Ministry for the Environment, Measuring emissions guide (2024 factors): Diesel bus 7.5 to 12 t', 'https://environment.govt.nz/publications/measuring-emissions-a-guide-for-organisations/', 'DESNZ has no per-vehicle-km bus factor (buses are per passenger-km only).', false)
ON CONFLICT (year, vehicle_class, fuel_type) DO NOTHING;

-- One row per completed trip: the factor used and the result, so reports
-- never change silently when a factor is edited (an admin re-runs the
-- calculation on purpose: Carbon -> Recalculate). Amounts in grams.
CREATE TABLE IF NOT EXISTS trip_emissions (
  trip_id             uuid          PRIMARY KEY REFERENCES trips (id) ON DELETE CASCADE,
  calculated_at       timestamptz   NOT NULL DEFAULT now(),
  completed_at        timestamptz   NOT NULL,
  ride_type           text          NOT NULL CHECK (ride_type IN ('carpool', 'shuttle')),
  vehicle_class       text          NOT NULL,
  fuel_type           text          NOT NULL,
  factor_id           uuid          REFERENCES emission_factors (id) ON DELETE SET NULL,
  factor_set          text          NOT NULL,
  factor_year         integer       NOT NULL,
  factor_kg_per_km    numeric(10,5) NOT NULL,
  factor_match        text          NOT NULL CHECK (factor_match IN ('exact', 'approximate')),
  baseline_kg_per_km  numeric(10,5) NOT NULL,
  distance_m          integer       NOT NULL,
  passenger_m         bigint        NOT NULL,
  passengers          integer       NOT NULL,
  emissions_g         bigint        NOT NULL,
  baseline_g          bigint        NOT NULL,
  avoided_g           bigint        NOT NULL,   -- may be negative
  unallocated_g       bigint        NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS trip_emissions_completed_idx ON trip_emissions (completed_at);

-- Each person's part of a trip: their share of the trip's CO2e (their
-- Scope 3 Cat. 7 footprint), what driving alone would have emitted, and
-- the difference.
CREATE TABLE IF NOT EXISTS trip_emission_shares (
  trip_id        uuid     NOT NULL REFERENCES trip_emissions (trip_id) ON DELETE CASCADE,
  user_id        uuid     NOT NULL REFERENCES users (id),
  role           text     NOT NULL CHECK (role IN ('driver', 'passenger')),
  booking_id     uuid     REFERENCES bookings (id) ON DELETE SET NULL,
  solo_m         integer  NOT NULL,
  allocated_g    bigint   NOT NULL,
  baseline_g     bigint   NOT NULL,
  avoided_g      bigint   NOT NULL,
  PRIMARY KEY (trip_id, user_id, role)
);
CREATE INDEX IF NOT EXISTS trip_emission_shares_user_idx ON trip_emission_shares (user_id);

-- =====================================================================
-- Group bookings: one booking can hold 1-6 seats (the shuttle seat map).
-- seat_numbers lists every seat the booking holds; seat_number stays the
-- first of them so older readers keep working. Existing rows are 1 seat
-- (seat_numbers NULL = just seat_number). A waitlisted group is promoted
-- only when all of its seats fit.
-- =====================================================================
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS seat_count integer NOT NULL DEFAULT 1
  CHECK (seat_count BETWEEN 1 AND 6);
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS seat_numbers integer[];
