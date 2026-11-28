// Starts Balakins. If DATABASE_URL is set (free Neon Postgres), classes, coins and pets are kept in the
// database, so nothing is lost when a free host restarts or wipes its disk.
'use strict';
const fs = require('fs'), path = require('path'), DATA = path.join(__dirname, 'data.json');
(async () => {
  if (process.env.DATABASE_URL) {
    const { Pool } = require('pg');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL) ? false : { rejectUnauthorized: false }, max: 2 });
    await pool.query('CREATE TABLE IF NOT EXISTS balakins (id TEXT PRIMARY KEY, v TEXT NOT NULL)');
    const r = await pool.query("SELECT v FROM balakins WHERE id = 'data'");
    if (r.rows[0]) fs.writeFileSync(DATA, r.rows[0].v);
    let busy = false, next = null;
    global.__dbSave = async json => {
      if (busy) { next = json; return; } busy = true;
      try { await pool.query("INSERT INTO balakins (id, v) VALUES ('data', $1) ON CONFLICT (id) DO UPDATE SET v = EXCLUDED.v", [json]); }
      catch (e) { console.error('Database save failed:', e.message); }
      busy = false; if (next) { const j = next; next = null; global.__dbSave(j); }
    };
    console.log('Saving to the database' + (r.rows[0] ? ' (loaded saved classes)' : ' (new)'));
  }
  require('./server.js');
})().catch(e => { console.error(e); process.exit(1); });
