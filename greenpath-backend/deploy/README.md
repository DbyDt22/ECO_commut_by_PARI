# Deploying ECO COMMUTE (Module 4 DevOps)

Target: one Ubuntu 22.04/24.04 cloud VM, with:

- **Nginx** in front, handling TLS (HTTPS and secure WebSockets, `wss://`).
- **PM2** keeping the Node backend running.
- **Postgres + PostGIS** on the same VM.

The admin dashboard is served as static files by the same Nginx.

```
phone app ──https/wss──┐
                       ├─ Nginx :443 (TLS, Let's Encrypt) ── 127.0.0.1:4000 Node (REST + /ws)  ── Postgres/PostGIS
admin browser ─https───┘        └─ admin.example.lk: greenpath-admin/dist (static)
```

Tested configuration (in a sandbox, with Nginx 1.24 and a self-signed certificate):

- `https://…/api/health` returns 200.
- Port 80 redirects to HTTPS (301).
- A WebSocket session over `wss://…/ws` works (hello, then ping/pong).
- A bad token is refused with 401 through Nginx.

## 1. Server packages

```bash
sudo apt update && sudo apt install -y nginx certbot python3-certbot-nginx postgresql postgis
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs
sudo npm install -g pm2
```

## 2. Database

```bash
sudo -u postgres createuser --pwprompt greenpath
sudo -u postgres createdb -O greenpath greenpath
sudo -u postgres psql -d greenpath -c "CREATE EXTENSION IF NOT EXISTS postgis; CREATE EXTENSION IF NOT EXISTS citext;"
```

## 3. Code and configuration

```bash
sudo mkdir -p /srv/greenpath && sudo chown $USER /srv/greenpath && cd /srv/greenpath
# copy or clone greenpath-backend and greenpath-admin here
cd greenpath-backend && npm ci && cp .env.example .env
```

In `.env`, set:

- `DATABASE_URL=postgresql://greenpath:<password>@localhost:5432/greenpath`
- a long random `JWT_SECRET` (`openssl rand -base64 32`)
- `CORS_ORIGINS=https://admin.example.lk`
- the SMTP settings
- optionally `CORPORATE_EMAIL_DOMAINS=yourcompany.lk`

Then build, migrate and import the road network:

```bash
npm run db:migrate
npx tsx scripts/import-osm-roads.ts       # road graph for routing (Module 1), once
npm run build
```

## 4. Process manager

```bash
mkdir -p logs
pm2 start deploy/ecosystem.config.cjs
pm2 save && pm2 startup                   # run the printed command so it starts on boot
pm2 logs greenpath-backend                # one JSON object per line (NODE_ENV=production)
```

Run **one instance only.** Live-tracking rooms and detector state live in memory. Running several instances would need a shared pub/sub such as Redis or Postgres LISTEN/NOTIFY.

## 5. Admin dashboard

```bash
cd /srv/greenpath/greenpath-admin && npm ci && npm run build   # -> dist/
```

## 6. Nginx and TLS

1. Point DNS for `api.example.lk` and `admin.example.lk` to the VM. Then copy the config into place:

   ```bash
   sudo cp /srv/greenpath/greenpath-backend/deploy/nginx/greenpath.conf /etc/nginx/sites-available/greenpath
   sudo sed -i 's/example\.lk/YOUR-DOMAIN/g' /etc/nginx/sites-available/greenpath
   sudo ln -s /etc/nginx/sites-available/greenpath /etc/nginx/sites-enabled/greenpath
   ```

2. The first time only, the `ssl_certificate` files don't exist yet, so get the certificates with Nginx stopped:

   ```bash
   sudo systemctl stop nginx
   sudo certbot certonly --standalone -d api.YOUR-DOMAIN -d admin.YOUR-DOMAIN
   ```

3. Check the config and start Nginx:

   ```bash
   sudo nginx -t && sudo systemctl start nginx
   ```

   Certbot renews automatically (`systemctl list-timers | grep certbot`).

## 7. Point the clients at it

- **Mobile app** `.env`: set `EXPO_PUBLIC_API_URL=https://api.YOUR-DOMAIN`. The app switches to `wss://` for live tracking by itself.
- **Admin dashboard:** it uses relative `/api` and `/ws` paths, which Nginx proxies on `admin.YOUR-DOMAIN`.

## Health checks and logging

- `GET https://api.YOUR-DOMAIN/api/health` returns HTTP 200 when healthy and 503 if the database is down. It reports:
  - `db`
  - `uptimeSeconds`
  - `realtime.connections`, `tripRooms`, `adminSockets` and `trackedTrips`
  - the last safety sweep (`safetyMonitor`)

  Point an uptime monitor at it (e.g. UptimeRobot, free).
- Log lines (JSON in production) include `ws_connected`, `ws_closed`, `ws_rejected`, `ws_error`, `safety_alert`, `safety_sweep`, `trip_arrived`, `trip_completed` and `location_retention_purge`. Read them with `pm2 logs`. `pm2 install pm2-logrotate` keeps them small.

## Location data

- GPS pings of trips that finished more than `SAFETY_LOCATION_RETENTION_DAYS` (default 30) days ago are deleted automatically, at start-up and every 6 hours.
- Full tracks are readable only through the admin-only `GET /api/admin/trips/:id/track`.
