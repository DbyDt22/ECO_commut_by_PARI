// PM2 process manager config for the backend (REST + WebSocket server).
//   npm run build && pm2 start deploy/ecosystem.config.cjs && pm2 save
// One instance only: live-tracking rooms and detector state are kept in
// memory (see src/realtime/hub.ts), so the WebSocket server must not be
// clustered without a shared pub/sub (Redis / Postgres LISTEN/NOTIFY).
module.exports = {
  apps: [
    {
      name: 'greenpath-backend',
      cwd: __dirname + '/..',
      script: 'dist/server.js',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_restarts: 20,
      restart_delay: 2000,
      max_memory_restart: '400M',
      kill_timeout: 5000,
      env: {
        NODE_ENV: 'production', // also makes logs one JSON object per line
        PORT: 4000,
        TRUST_PROXY: 1, // behind Nginx: real client IPs for rate limits + logs
      },
      out_file: 'logs/out.log',
      error_file: 'logs/error.log',
      time: true,
    },
  ],
};
