// Starts Balakins. If DATABASE_URL is set (free Neon Postgres), classes, coins and pets are kept in the
// database, so nothing is lost when a free host restarts or wipes its disk.
'use strict';
process.env.TZ = process.env.TZ || 'Australia/Hobart'; // days, homework and terms follow Tasmanian time
const fs = require('fs'), path = require('path'), DATA = path.join(__dirname, 'data.json');
(async () => {
  if (process.env.DATABASE_URL) {
    const { Pool } = require('pg');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL) ? false : { rejectUnauthorized: false }, max: 2 });
    pool.on('error', e => console.error('Database connection dropped (will reconnect):', e.message)); // Neon sleeps when idle: never crash on that
    await pool.query('CREATE TABLE IF NOT EXISTS balakins (id TEXT PRIMARY KEY, v TEXT NOT NULL)');
    const r = await pool.query("SELECT v FROM balakins WHERE id = 'data'");
    if (r.rows[0]) fs.writeFileSync(DATA, r.rows[0].v);
    let busy = false, next = null;
    global.__dbStatus = { ok: true, lastSave: null, lastError: null, saves: 0, bytes: 0 };
    global.__dbSave = async json => {
      if (busy) { next = json; return; } busy = true;
      for (let tries = 0; tries < 4; tries++) {   // retry: the free database may be waking up
        try { await pool.query("INSERT INTO balakins (id, v) VALUES ('data', $1) ON CONFLICT (id) DO UPDATE SET v = EXCLUDED.v", [json]); Object.assign(global.__dbStatus, { ok: true, lastSave: new Date().toISOString(), bytes: json.length }); global.__dbStatus.saves++; break; }
        catch (e) { console.error('Database save failed (try ' + (tries + 1) + '):', e.message); Object.assign(global.__dbStatus, { ok: false, lastError: e.message }); await new Promise(r => setTimeout(r, 1500 * (tries + 1))); }
      }
      busy = false; if (next) { const j = next; next = null; global.__dbSave(j); }
    };
    const flush = () => { try { const j = fs.readFileSync(DATA, 'utf8'); return pool.query("INSERT INTO balakins (id, v) VALUES ('data', $1) ON CONFLICT (id) DO UPDATE SET v = EXCLUDED.v", [j]); } catch (e) { } };
    for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, async () => { console.log('Shutting down: saving to the database first'); try { if (global.__flushNow) global.__flushNow(); await flush(); } catch (e) { } process.exit(0); });
    console.log('Saving to the database' + (r.rows[0] ? ' (loaded saved classes)' : ' (new)'));
  }
  require('./server.js');
})().catch(e => { console.error(e); process.exit(1); });
