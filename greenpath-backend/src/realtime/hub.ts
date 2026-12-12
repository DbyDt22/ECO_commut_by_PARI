// In-memory room registry for the WebSocket server. Kept separate from the
// socket handling so REST routes (e.g. POST /api/sos, trip start/complete)
// can push live events without importing the server itself.
//
// Rooms:
//  - one per trip id: the driver + confirmed riders (+ admins watching it)
//  - one shared "admins" room: every admin connection that asked for alerts
//
// Single-process only. Scaling to several server instances would need a
// shared pub/sub (e.g. Postgres LISTEN/NOTIFY or Redis) — out of scope here.
import type { WebSocket } from 'ws';

const tripRooms = new Map<string, Set<WebSocket>>();
const adminRoom = new Set<WebSocket>();

export function joinTrip(tripId: string, socket: WebSocket): void {
  let room = tripRooms.get(tripId);
  if (!room) {
    room = new Set();
    tripRooms.set(tripId, room);
  }
  room.add(socket);
}

export function leaveTrip(tripId: string, socket: WebSocket): void {
  const room = tripRooms.get(tripId);
  if (!room) return;
  room.delete(socket);
  if (room.size === 0) tripRooms.delete(tripId);
}

export function joinAdmins(socket: WebSocket): void {
  adminRoom.add(socket);
}

// Removes a closed socket from every room it was in.
export function leaveAll(socket: WebSocket): void {
  for (const [tripId, room] of tripRooms) {
    room.delete(socket);
    if (room.size === 0) tripRooms.delete(tripId);
  }
  adminRoom.delete(socket);
}

function send(socket: WebSocket, payload: unknown): void {
  // 1 === WebSocket.OPEN
  if (socket.readyState === 1) {
    socket.send(JSON.stringify(payload));
  }
}

export function broadcastToTrip(tripId: string, payload: unknown): void {
  const room = tripRooms.get(tripId);
  if (!room) return;
  for (const socket of room) send(socket, payload);
}

export function broadcastToAdmins(payload: unknown): void {
  for (const socket of adminRoom) send(socket, payload);
}

export function roomSize(tripId: string): number {
  return tripRooms.get(tripId)?.size ?? 0;
}

export function hubStats(): { tripRooms: number; adminSockets: number } {
  return { tripRooms: tripRooms.size, adminSockets: adminRoom.size };
}
