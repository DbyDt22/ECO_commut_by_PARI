import { randomUUID } from 'node:crypto';
import { pool } from '../db/client.js';
import type { DeclaredClass, FuelType } from '../carbon/emissions.js';

export type VehicleRow = {
  id: string;
  driver_id: string;
  plate: string;
  model: string;
  capacity: number;
  is_active: boolean;
  created_at: Date;
  fuel_type: FuelType;
  vehicle_class: DeclaredClass;
};

export type RegisterVehicleInput = {
  plate: string;
  model?: string;
  capacity: number;
  // Module 3 carbon: picks the emission factor. Optional; 'unknown' /
  // 'auto' (from the seat count) when not given.
  fuelType?: FuelType;
  vehicleClass?: DeclaredClass;
};

// Drivers can own more than one shuttle over time (a replacement vehicle,
// a second route), so this always inserts a new row rather than
// upserting on plate — plate isn't even unique across drivers, since two
// different drivers could (in theory) both mistype the same value and we
// don't want that to collide.
export async function registerVehicle(
  driverId: string,
  input: RegisterVehicleInput,
): Promise<VehicleRow> {
  const result = await pool.query<VehicleRow>(
    `INSERT INTO vehicles (id, driver_id, plate, model, capacity, fuel_type, vehicle_class)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [randomUUID(), driverId, input.plate, input.model ?? '', input.capacity, input.fuelType ?? 'unknown',
     input.vehicleClass ?? 'auto'],
  );

  return result.rows[0];
}

export async function listVehiclesForDriver(driverId: string): Promise<VehicleRow[]> {
  const result = await pool.query<VehicleRow>(
    `SELECT * FROM vehicles WHERE driver_id = $1 ORDER BY created_at DESC`,
    [driverId],
  );

  return result.rows;
}

export type GetVehicleResult =
  | { ok: true; vehicle: VehicleRow }
  | { ok: false; reason: 'not_found' | 'not_your_vehicle' | 'inactive' };

// Shared ownership/active check used by trip creation (Step 2) so the
// same rules apply wherever a vehicle is looked up by id.
export async function getOwnedActiveVehicle(
  vehicleId: string,
  driverId: string,
): Promise<GetVehicleResult> {
  const result = await pool.query<VehicleRow>(
    'SELECT * FROM vehicles WHERE id = $1',
    [vehicleId],
  );

  const vehicle = result.rows[0];

  if (!vehicle) {
    return { ok: false, reason: 'not_found' };
  }

  if (vehicle.driver_id !== driverId) {
    return { ok: false, reason: 'not_your_vehicle' };
  }

  if (!vehicle.is_active) {
    return { ok: false, reason: 'inactive' };
  }

  return { ok: true, vehicle };
}

export type UpdateVehicleResult =
  | { ok: true; vehicle: VehicleRow }
  | { ok: false; reason: 'not_found' | 'not_your_vehicle' };

// The owner corrects what the vehicle burns / its size (Module 3). Trips
// already completed keep the CO2e they were recorded with until an admin
// recalculates.
export async function updateVehicleEmissionProfile(
  vehicleId: string,
  driverId: string,
  changes: { fuelType?: FuelType; vehicleClass?: DeclaredClass },
): Promise<UpdateVehicleResult> {
  const found = await pool.query<VehicleRow>('SELECT * FROM vehicles WHERE id = $1', [vehicleId]);
  const vehicle = found.rows[0];
  if (!vehicle) return { ok: false, reason: 'not_found' };
  if (vehicle.driver_id !== driverId) return { ok: false, reason: 'not_your_vehicle' };
  const result = await pool.query<VehicleRow>(
    `UPDATE vehicles SET fuel_type = coalesce($2, fuel_type), vehicle_class = coalesce($3, vehicle_class)
     WHERE id = $1 RETURNING *`,
    [vehicleId, changes.fuelType ?? null, changes.vehicleClass ?? null],
  );
  return { ok: true, vehicle: result.rows[0] };
}
