#!/usr/bin/env node
'use strict';

/**
 * Tunely Discord Rich Presence — desktop companion.
 *
 * Why a desktop companion at all? Discord Rich Presence is set over a
 * local IPC socket by an app running on the same computer as the Discord
 * desktop client. A phone (the Tunely mobile app) has no way to set it —
 * there is no public Discord API for setting a user's presence from a
 * server or a mobile app. So this small Node script runs on your
 * Mac/Windows/Linux machine next to Discord, polls the Tunely backend for
 * what you're playing, and mirrors it into Discord.
 *
 * Sources (TUNELY_PRESENCE_SOURCE):
 *   auto    backend first; local now-playing file as fallback (default)
 *   backend only GET {TUNELY_BACKEND_URL}/api/discord/presence
 *   file    only the local now-playing JSON file (no backend needed)
 *
 * Usage:
 *   node index.js              run the companion
 *   node index.js --once       poll once, set/clear once, exit
 *   node index.js --dry-run    print the activity JSON, don't touch Discord
 *   node index.js --help
 *
 * Config comes from the environment, a `.env` file next to this script, or
 * a `config.json` next to this script (environment wins). See
 * `.env.example` / `config.example.json` and README.md. No secrets are
 * needed: the Discord client ID is a public identifier, not a secret.
 */

const fs = require('node:fs');
const path = require('node:path');
const { normalizePresence, buildActivity, activitySignature } = require('./presence');

const HERE = __dirname;

// ---------------------------------------------------------------- config

function loadDotEnv(file) {
  try {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!match || line.trimStart().startsWith('#')) continue;
      const [, key, rawValue] = match;
      if (process.env[key] != null) continue;
      process.env[key] = rawValue.replace(/^(['"])(.*)\1$/, '$2');
    }
  } catch { /* no .env file — fine */ }
}

function loadConfigFile(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

loadDotEnv(path.join(HERE, '.env'));
const fileConfig = loadConfigFile(path.join(HERE, 'config.json'));

function setting(envName, configKey, fallback) {
  const fromEnv = process.env[envName];
  if (fromEnv != null && fromEnv !== '') return fromEnv;
  const fromFile = fileConfig[configKey];
  if (fromFile != null && fromFile !== '') return String(fromFile);
  return fallback;
}

const config = {
  clientId: setting('DISCORD_CLIENT_ID', 'discordClientId', ''),
  backendUrl: setting(
    'TUNELY_BACKEND_URL', 'backendUrl', 'https://tunely-henna.vercel.app',
  ).replace(/\/+$/, ''),
  // Optional: only if your backend protects /api/discord/presence.
  presenceToken: setting('TUNELY_PRESENCE_TOKEN', 'presenceToken', ''),
  // The backend stores presence per session cookie; set this to the
  // app's tunely_session cookie value if your backend requires it.
  backendCookie: setting('TUNELY_BACKEND_COOKIE', 'backendCookie', ''),
  source: setting('TUNELY_PRESENCE_SOURCE', 'source', 'auto').toLowerCase(),
  nowPlayingFile: path.resolve(
    HERE,
    setting('TUNELY_NOW_PLAYING_FILE', 'nowPlayingFile', 'now-playing.json'),
  ),
  pollMs: Math.max(2000, Number(setting('TUNELY_POLL_MS', 'pollMs', '5000')) || 5000),
  largeImageKey: setting('TUNELY_LARGE_IMAGE_KEY', 'largeImageKey', 'tunely'),
  smallImageKey: setting('TUNELY_SMALL_IMAGE_KEY', 'smallImageKey', ''),
  showButton: setting('TUNELY_SHOW_BUTTON', 'showButton', 'true') !== 'false',
};

const args = new Set(process.argv.slice(2));
const dryRun = args.has('--dry-run');
const once = args.has('--once') || dryRun;

if (args.has('--help') || args.has('-h')) {
  console.log(`Tunely Discord Rich Presence companion

  node index.js            run (polls every ${config.pollMs}ms, Ctrl+C to stop)
  node index.js --once     poll + set/clear once, then exit
  node index.js --dry-run  print the activity JSON without touching Discord

Config: DISCORD_CLIENT_ID (required, see README), TUNELY_BACKEND_URL,
TUNELY_PRESENCE_SOURCE=auto|backend|file, TUNELY_NOW_PLAYING_FILE,
TUNELY_POLL_MS, TUNELY_LARGE_IMAGE_KEY, TUNELY_SMALL_IMAGE_KEY.`);
  process.exit(0);
}

function log(message) {
  console.log(`[tunely-discord] ${message}`);
}

// ------------------------------------------------------------- data sources

async function fetchBackendPresence() {
  const headers = { Accept: 'application/json' };
  if (config.presenceToken) headers.Authorization = `Bearer ${config.presenceToken}`;
  if (config.backendCookie) headers.Cookie = config.backendCookie;
  const response = await fetch(`${config.backendUrl}/api/discord/presence`, {
    headers,
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(`backend /api/discord/presence → HTTP ${response.status}`);
  }
  return response.json();
}

function readNowPlayingFile() {
  return JSON.parse(fs.readFileSync(config.nowPlayingFile, 'utf8'));
}

/** Returns a normalised presence, or null when no source could be read. */
async function pollPresence() {
  const errors = [];
  if (config.source !== 'file') {
    try {
      return normalizePresence(await fetchBackendPresence());
    } catch (error) {
      errors.push(error.message);
      if (config.source === 'backend') throw error;
    }
  }
  if (config.source !== 'backend') {
    try {
      return normalizePresence(readNowPlayingFile());
    } catch (error) {
      if (error.code !== 'ENOENT') errors.push(`now-playing file: ${error.message}`);
    }
  }
  if (errors.length) log(`no presence source available (${errors.join('; ')})`);
  return null;
}

// ------------------------------------------------------------ Discord IPC

let client = null;
let connected = false;
let lastSignature = null;
let reconnectTimer = null;
let reconnectDelayMs = 5000;

function createClient() {
  // Required lazily so --dry-run works before `npm install`.
  const RPC = require('discord-rpc');
  const rpc = new RPC.Client({ transport: 'ipc' });
  rpc.on('ready', () => {
    connected = true;
    reconnectDelayMs = 5000;
    lastSignature = null; // force a re-send after (re)connect
    log(`connected to Discord as ${rpc.user?.username ?? 'unknown user'}`);
    void tick();
  });
  rpc.on('disconnected', () => {
    if (connected) log('Discord disconnected — will keep retrying');
    connected = false;
    scheduleReconnect();
  });
  return rpc;
}

function scheduleReconnect() {
  if (once || reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connect();
  }, reconnectDelayMs);
  reconnectDelayMs = Math.min(reconnectDelayMs * 2, 60_000);
}

async function connect() {
  client = createClient();
  try {
    await client.login({ clientId: config.clientId });
  } catch (error) {
    connected = false;
    log(
      `couldn't reach Discord (${error.message}). `
      + 'Is the Discord desktop app running and logged in?',
    );
    scheduleReconnect();
  }
}

/**
 * Send the activity. discord-rpc@4's setActivity() silently drops the
 * activity `type`, so send the raw SET_ACTIVITY IPC request (with
 * type 2 = Listening) and fall back to setActivity() if Discord rejects
 * the raw form.
 */
async function sendActivity(activity) {
  const raw = {
    type: activity.type,
    details: activity.details,
    state: activity.state,
    timestamps: {
      start: activity.startTimestamp,
      ...(activity.endTimestamp ? { end: activity.endTimestamp } : {}),
    },
    assets: {
      large_image: activity.largeImageKey,
      large_text: activity.largeImageText,
      ...(activity.smallImageKey
        ? { small_image: activity.smallImageKey, small_text: activity.smallImageText }
        : {}),
    },
    ...(activity.buttons ? { buttons: activity.buttons } : {}),
    instance: false,
  };
  try {
    await client.request('SET_ACTIVITY', { pid: process.pid, activity: raw });
  } catch {
    const { type, ...withoutType } = activity;
    await client.setActivity(withoutType);
  }
}

async function applyPresence(presence) {
  const activity = buildActivity(presence, {
    largeImageKey: config.largeImageKey,
    smallImageKey: config.smallImageKey || undefined,
    showButton: config.showButton,
  });
  const signature = activitySignature(activity);
  if (signature === lastSignature) return;
  lastSignature = signature;

  if (!activity) {
    await client.clearActivity();
    log('presence cleared (nothing playing / paused / disabled)');
    return;
  }
  await sendActivity(activity);
  log(`Listening to ${presence.title}${presence.artist ? ` — ${presence.artist}` : ''}`);
}

// ------------------------------------------------------------------- loop

let ticking = false;
async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    const presence = await pollPresence();
    if (presence == null) return; // no source read — leave presence as-is
    if (dryRun) {
      const activity = buildActivity(presence, {
        largeImageKey: config.largeImageKey,
        smallImageKey: config.smallImageKey || undefined,
        showButton: config.showButton,
      });
      console.log(JSON.stringify({ presence, activity }, null, 2));
      return;
    }
    if (connected) await applyPresence(presence);
  } catch (error) {
    log(`poll failed: ${error.message}`);
  } finally {
    ticking = false;
  }
}

async function main() {
  if (!['auto', 'backend', 'file'].includes(config.source)) {
    console.error(`TUNELY_PRESENCE_SOURCE must be auto, backend or file (got "${config.source}")`);
    process.exit(2);
  }
  if (!dryRun && !config.clientId) {
    console.error(
      'DISCORD_CLIENT_ID is not set.\n'
      + 'Create a Discord application (https://discord.com/developers/applications),\n'
      + 'copy its Application ID, and put it in discord-presence/.env — see README.md.',
    );
    process.exit(2);
  }

  log(
    `source=${config.source} backend=${config.backendUrl} `
    + `poll=${config.pollMs}ms${dryRun ? ' (dry run)' : ''}`,
  );

  if (dryRun) {
    await tick();
    return;
  }

  await connect();
  if (once) {
    if (connected) await tick();
    else process.exitCode = 1;
    try { await client?.destroy(); } catch { /* already gone */ }
    return;
  }

  const timer = setInterval(() => { void tick(); }, config.pollMs);

  const shutdown = async (signal) => {
    log(`${signal} — clearing presence and exiting`);
    clearInterval(timer);
    if (reconnectTimer) clearTimeout(reconnectTimer);
    try {
      if (connected) await client.clearActivity();
      await client?.destroy();
    } catch { /* Discord already closed */ }
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((error) => {
  console.error(`[tunely-discord] fatal: ${error.message}`);
  process.exit(1);
});
