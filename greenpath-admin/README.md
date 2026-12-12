# ECO COMMUTE — Shuttle Admin (web)

The admin web dashboard for the GreenPath / ECO COMMUTE platform
(Module 5, part 1). React + Vite + TypeScript, talking to
`greenpath-backend`'s `/api/admin/*` endpoints and its WebSocket.

| Page | What it shows |
|---|---|
| **Overview** | Seats filled today, live trips, open alerts, bookings, waitlist, vehicles, employees; last-7-days seat chart; today's trips; open alerts. Refreshes every 30 s and instantly on new alerts. |
| **Live map** | Every running trip on a real map (Leaflet + OpenStreetMap): planned route, live vehicle position streaming over WebSocket, coloured by safety stage. |
| **Safety alerts** | SOS presses + route-deviation alerts (warning / admin alert / auto-SOS). Acknowledge / resolve. New alerts appear instantly, with a pop-up anywhere in the dashboard. |
| **Trips** | All trips with filters (today / 7 days / upcoming / all, status, driver or plate search). Detail: route map, passengers + waitlist, alerts, cancel a trip that hasn't started. |
| **Fleet** | Every employee vehicle with owner and trip counts. Deactivate / activate. |
| **Employees** | Everyone, with vehicles / trips driven / seats booked. Make or remove admins (can't change your own role or remove the last admin). |

Only accounts with `role = 'admin'` can sign in. The backend checks this on
every `/api/admin/*` request.

## Run it

```bash
npm install
cp .env.example .env        # optional — defaults to backend on http://localhost:4000
npm run dev                 # http://localhost:5173
```

The backend must be running (`npm run dev` in `greenpath-backend`). In
development, Vite proxies `/api` and `/ws` to it (see `vite.config.ts`),
so the backend needs no CORS change.

**First admin:** sign up in the mobile app (or via the API), then in Postgres:

```sql
UPDATE users SET role = 'admin' WHERE email = 'you@company.com';
```

After that, admins can make other admins from the Employees page.

**Demo data** for a review or demo (from `greenpath-backend`, with the backend running):

```bash
npx tsx scripts/seed-demo.ts          # sign in as admin@demo.greenpath / demo12345
npx tsx scripts/seed-demo.ts --clear  # remove all demo data
```

## Build

```bash
npm run build     # type-check + production build into dist/
npm run preview   # serve the build locally
```

For a deployment on a different origin than the API, set `VITE_API_URL`
before building and add the dashboard's origin to the backend's
`CORS_ORIGINS`.

## Notes / limits

- The admin's JWT is kept in `localStorage`, which is fine for an internal
  tool on a trusted machine. A public deployment should switch to an
  httpOnly cookie.
- Map tiles come from the public OpenStreetMap tile server (fine for
  development and demos; heavy production use needs a tile provider).
- The government (anonymised, city-wide) dashboard is a separate later step
  (k-anonymity / differential privacy).
