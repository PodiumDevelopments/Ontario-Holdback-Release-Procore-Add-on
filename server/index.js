// Starts the Form 6 server:  npm start   (reads .env – see .env.example)
import { createServer } from 'node:http';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createApp } from './app.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const config = loadConfig();
const db = openDb(config.dataDir);
const server = createServer(createApp({ config, db, distDir: join(root, 'dist') }));

server.listen(config.port, () => {
  console.log(`Form 6 server on ${config.appUrl}`);
  console.log(`Data file: ${join(config.dataDir, 'db.json')}`);
  // On Render, only a mounted disk survives restarts and deploys; the app folder is wiped each time.
  if (process.env.RENDER && !process.env.DATA_DIR) {
    console.warn('WARNING: DATA_DIR is not set, so sign-ins, settings and release tracking are lost on every restart or deploy. ' +
                 'Set DATA_DIR to the mount path of a Render disk (e.g. /var/data).');
  }
  if (!config.procoreConfigured) console.log('Procore is not configured – pages run in local (browser storage) mode. See .env.example.');
  else console.log(`Procore: ${config.apiUrl} · redirect URI to register: ${config.redirectUri}`);
});
const stop = () => { db.flush(); server.close(() => process.exit(0)); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
