// Shapes returned by the backend's /api/admin/* endpoints.
import type { GeoPoint } from './api';

export type AdminUser = {
  id: string;
  fullName: string;
  email: string;
  role: string;
};

export type AlertLevel = 'warning' | 'admin_alert' | 'sos';
export type AlertStatus = 'open' | 'acknowledged' | 'resolved';

// Module 4: what the anomaly was.
export type AlertKind = 'off_route' | 'manual' | 'stall' | 'signal_lost' | 'overdue';

export type SafetyAlert = {
  id: string;
  tripId: string | null;
  raisedBy: string | null;
  raisedByName: string | null;
  level: AlertLevel;
  source: 'detector' | 'manual';
  kind?: AlertKind;
  status: AlertStatus;
  location: GeoPoint | null;
  deviationMeters: number | null;
  message: string;
  vehiclePlate: string | null;
  createdAt: string;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
};

export type Overview = {
  generatedAt: string;
  today: {
    trips: number;
    scheduled: number;
    inProgress: number;
    completed: number;
    cancelled: number;
    seatsBooked: number;
    seatCapacity: number;
    fillPercent: number | null;
  };
  liveTrips: number;
  bookingsToday: number;
  waitlisted: number;
  openAlerts: { warning: number; admin_alert: number; sos: number; total: number };
  employees: number;
  admins: number;
  activeVehicles: number;
  last7Days: Array<{ day: string; trips: number; seatsBooked: number; seatCapacity: number }>;
};

export type TripStatus = 'scheduled' | 'in_progress' | 'completed' | 'cancelled';

export type AdminTrip = {
  id: string;
  status: TripStatus;
  departureTime: string;
  startedAt: string | null;
  completedAt: string | null;
  arrivedAt?: string | null; // Module 4 trip-end detection
  autoCompleted?: boolean;
  origin: GeoPoint;
  destination: GeoPoint;
  seatCapacity: number;
  seatsBooked: number;
  waitlisted: number;
  womenOnly: boolean;
  routeDistanceMeters: number | null;
  driverId: string;
  driverName: string;
  vehicleId: string;
  vehiclePlate: string;
  vehicleModel: string;
  openAlerts: number;
};

export type LiveTrip = AdminTrip & {
  routePath: GeoPoint[];
  lastLocation: { lat: number; lng: number; deviationMeters: number | null; recordedAt: string } | null;
  highestOpenAlert: AlertLevel | null;
};

export type Passenger = {
  bookingId: string;
  riderName: string;
  status: 'confirmed' | 'waitlisted';
  seatNumber: number | null;
  waitlistPosition: number | null;
  hasCustomStop: boolean;
  bookedAt: string;
};

export type Vehicle = {
  id: string;
  plate: string;
  model: string;
  capacity: number;
  isActive: boolean;
  fuelType: string;
  vehicleClass: string;
  ownerId: string;
  ownerName: string;
  ownerEmail: string;
  tripsTotal: number;
  tripsUpcoming: number;
  createdAt: string;
};

export type Employee = {
  id: string;
  fullName: string;
  email: string;
  company: string;
  role: string;
  preferredMode: 'passenger' | 'driver' | null;
  emailVerified: boolean;
  vehicles: number;
  tripsDriven: number;
  bookings: number;
  createdAt: string;
  balanceCents: number;
  womenOnlyStatus: WomenOnlyStatus;
};

// Module 4: women-only ride access, confirmed by an admin.
export type WomenOnlyStatus = 'none' | 'pending' | 'approved' | 'rejected';

export type TripTrack = {
  total: number;
  retentionDays: number;
  points: { lat: number; lng: number; deviationMeters: number | null; recordedAt: string }[];
};

// Module 3 wallet.
export type LedgerKind = 'topup' | 'employer_credit' | 'ride_fare' | 'ride_earning';

export type WalletTransaction = {
  id: string;
  amountCents: number;
  kind: LedgerKind;
  tripId: string | null;
  note: string;
  createdAt: string;
  userName: string;
  userEmail: string;
  createdByName: string | null;
};

export type WalletSummary = {
  totalBalanceCents: number;
  negativeBalances: number;
  thisMonth: { topupCents: number; employerCreditCents: number; faresCents: number; settledTrips: number };
};

export type FareRider = {
  bookingId: string;
  riderId: string;
  riderName: string;
  baseCents: number;
  detourCents: number;
  totalCents: number;
  marginalDetourMeters: number;
  shapleyTotalCents: number;
};

export type TripFare = {
  currency: string;
  settled: boolean;
  settledAt: string | null;
  preWallet: boolean;
  estimate: boolean;
  fare: {
    totalCents: number;
    directCents: number;
    detourCents: number;
    driverShareCents: number;
    routeMeters: number;
    ratePerKmCents: number;
    shapleyComputed: boolean;
    passengerCount: number;
    riders: FareRider[];
  };
};

// WebSocket messages the dashboard cares about.
export type ServerMessage =
  | { type: 'hello'; userId: string; role: string }
  | { type: 'joined'; tripId: string | null; as: string }
  | {
      type: 'location';
      tripId: string;
      lat: number;
      lng: number;
      deviationMeters: number | null;
      stage: 'normal' | AlertLevel;
      recordedAt: string;
    }
  | { type: 'safety_alert'; alert: SafetyAlert }
  | { type: 'activity'; entry: ActivityEntry }
  | { type: 'alert_updated'; alert: SafetyAlert }
  | { type: 'back_on_route'; tripId: string }
  | { type: 'trip_status'; tripId: string; status: string }
  | { type: 'error'; message: string };

// --- Admin: activity log + database management ---

export type ActivityEntry = {
  id: string;
  at: string;
  actorId: string | null;
  actorName: string | null;
  actorEmail: string | null;
  actorRole: string | null;
  action: string;
  outcome: 'ok' | 'failed';
  statusCode: number | null;
  entityType: string | null;
  entityId: string | null;
  summary: string;
  details: Record<string, unknown>;
  ip: string | null;
};

export type ActivityStats = {
  range: '24h' | '7d' | '30d';
  unit: 'hour' | 'day';
  timezone: string;
  labels: string[];
  series: Record<string, { label: string; values: number[]; total: number }>;
};

export type TableMode = 'edit' | 'append' | 'readonly';

export type DbTableSummary = {
  name: string;
  label: string;
  group: string;
  description: string;
  mode: TableMode;
  rows: number;
  bytes: number | null;
};

export type ColumnKind = 'text' | 'integer' | 'number' | 'boolean' | 'datetime' | 'date' | 'uuid' | 'json' | 'geometry' | 'other';

export type DbColumn = {
  name: string;
  type: string;
  kind: ColumnKind;
  nullable: boolean;
  hasDefault: boolean;
  generated: boolean;
  editable: boolean;
  options: string[] | null;
  references: { table: string; column: string } | null;
};

export type DbTableMeta = {
  name: string;
  label: string;
  group: string;
  description: string;
  mode: TableMode;
  pk: string;
  insertable: boolean;
  noInsertReason: string | null;
  note: string | null;
  titleColumn: string | null;
  passwordField: boolean;
  searchable: string[];
  defaultSort: { column: string; dir: 'asc' | 'desc' };
  columns: DbColumn[];
  referencedBy: { table: string; column: string }[];
};

export type DbRow = Record<string, unknown>;

export type DbFilter = { column: string; op: 'eq' | 'neq' | 'contains' | 'gt' | 'lt' | 'is_null' | 'not_null'; value?: string };

export type DbListResponse = {
  meta: DbTableMeta;
  rows: DbRow[];
  total: number;
  page: number;
  pageSize: number;
  sort: string;
  dir: 'asc' | 'desc';
};

export type DbRowResponse = {
  meta: DbTableMeta;
  row: DbRow;
  related: { table: string; column: string; label: string; count: number }[];
  activity: ActivityEntry[];
};

export type QueryStat = { text: string; calls: number; totalMs: number; avgMs: number; maxMs: number; errors: number; avgRows: number; lastAt: string };

export type DbHealth = {
  server: { version: string; database: string; databaseBytes: number; startedAt: string; maxConnections: number; timezone: string };
  connections: { byState: { state: string; count: number }[]; total: number; appPool: { total: number; idle: number; waiting: number } };
  activity: {
    cacheHitRatio: number | null;
    commits: number;
    rollbacks: number;
    rollbackRatio: number | null;
    deadlocks: number | null;
    tempBytes: number | null;
    rowsInserted: number | null;
    rowsUpdated: number | null;
    rowsDeleted: number | null;
    rowsFetched: number | null;
    statsSince: string;
  };
  tables: {
    name: string;
    browsable: boolean;
    liveRows: number | null;
    deadRows: number | null;
    seqScans: number | null;
    indexScans: number | null;
    inserts: number | null;
    updates: number | null;
    deletes: number | null;
    lastVacuum: string | null;
    lastAnalyze: string | null;
    totalBytes: number | null;
    tableBytes: number | null;
    indexBytes: number | null;
  }[];
  indexes: { table: string; name: string; scans: number | null; bytes: number | null; unique: boolean; primary: boolean }[];
  liveQueries: {
    pid: number;
    user: string | null;
    application: string | null;
    client: string | null;
    state: string | null;
    wait: string | null;
    runningSeconds: number | null;
    connectedSeconds: number | null;
    query: string;
  }[];
  extensions: { name: string; version: string }[];
  queryStats: {
    since: string;
    slowThresholdMs: number;
    distinctQueries: number;
    totalCalls: number;
    totalErrors: number;
    byTotalTime: QueryStat[];
    byAverage: QueryStat[];
    recentSlow: { at: string; ms: number; text: string; error: boolean }[];
  };
  sizeHistory: { at: string; databaseBytes: number; totalRows: number; connections: number }[];
};

// --- Module 3: carbon -------------------------------------------------------

export type CarbonFactor = {
  id: string;
  factorSet: string;
  year: number;
  vehicleClass: string;
  fuelType: string;
  kgPerKm: number;
  source: string;
  sourceUrl: string;
  notes: string;
  isLocal: boolean;
  updatedAt: string;
};

export type CarbonData = {
  range: { from: string; to: string; timezone: string };
  totals: {
    trips: number;
    passengers: number;
    emissionsKg: number;
    baselineKg: number;
    avoidedKg: number;
    unallocatedKg: number;
    vehicleKm: number;
    passengerKm: number;
    gramsPerPassengerKm: number | null;
    reductionPercent: number | null;
    approximateSharePercent: number;
  };
  monthly: Array<{ month: string; trips: number; emissionsKg: number; avoidedKg: number; baselineKg: number }>;
  byRideType: Array<{
    rideType: 'carpool' | 'shuttle';
    trips: number;
    passengers: number;
    emissionsKg: number;
    avoidedKg: number;
    vehicleKm: number;
    passengerKm: number;
    gramsPerPassengerKm: number | null;
  }>;
  byVehicle: Array<{
    vehicleClass: string;
    fuelType: string;
    kgPerKm: number;
    approximate: boolean;
    trips: number;
    emissionsKg: number;
    vehicleKm: number;
  }>;
  topSavers: Array<{ userId: string; name: string; company: string; trips: number; avoidedKg: number; footprintKg: number }>;
  dataQuality: {
    unknownFuelVehicles: Array<{ id: string; plate: string; model: string; seats: number; vehicleClass: string; driverName: string }>;
    tripsNotCalculated: number;
  };
  factors: CarbonFactor[];
  currentYear: number;
};

export type GriReportRow = {
  period: string;
  rideType: 'carpool' | 'shuttle' | 'all';
  trips: number;
  passengers: number;
  vehicleMeters: number;
  passengerMeters: number;
  emissionsGrams: number;
  baselineGrams: number;
  avoidedGrams: number;
  approximateGrams: number;
};

export type GriReport = {
  year: number;
  timezone: string;
  company: string | null;
  rows: GriReportRow[];
  total: GriReportRow;
  factorSets: string[];
  tripsNotCalculated: number;
};
