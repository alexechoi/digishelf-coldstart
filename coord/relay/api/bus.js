import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { neon } from '@neondatabase/serverless';

const MAX_TEXT_BYTES = 3800;
const STREAM_MS = 40000;

function startPosition(since) {
  if (since === 'all') return { id: '0' };
  if (/^\d{1,18}$/.test(since)) return { id: since };
  const match = /^(\d{1,6})([smhd])$/.exec(since);
  if (!match) return null;
  const seconds = Number(match[1]) * { s: 1, m: 60, h: 3600, d: 86400 }[match[2]];
  return { time: new Date(Date.now() - seconds * 1000).toISOString() };
}

function event(row, topic) {
  return {
    id: String(row.id), time: Math.floor(new Date(row.created_at).getTime() / 1000),
    event: 'message', topic: topic + '-' + row.channel, message: row.body,
    title: row.title, tags: row.tags, priority: row.priority
  };
}

async function publish(req, res, sql, channel, topic) {
  const body = req.body;
  if (typeof body !== 'string' || !body.trim() || Buffer.byteLength(body) > MAX_TEXT_BYTES) {
    return res.status(400).end('Invalid message');
  }
  if (body.includes(topic) || /tk_[A-Za-z0-9_-]{10,}/.test(body)) {
    return res.status(400).end('Credential in message');
  }
  const tags = String(req.headers.tags || '').split(',').filter(Boolean);
  const title = String(req.headers.title || channel).slice(0, 200);
  const priority = Number(req.headers.priority || 3);
  if (!Number.isInteger(priority) || priority < 1 || priority > 5 || tags.length > 10) {
    return res.status(400).end('Invalid message headers');
  }
  // Serialize append transactions so an advancing read cursor cannot skip a late commit.
  const [, rows] = await sql.transaction([
    sql`SELECT pg_advisory_xact_lock(483721)`,
    sql`INSERT INTO bus_message(channel, body, tags, title, priority)
        VALUES (${channel}, ${body}, ${tags}, ${title}, ${priority}) RETURNING *`
  ]);
  return res.json(event(rows[0], topic));
}

async function read(req, res, sql, channels, topic) {
  const poll = req.query.poll === '1';
  let position = startPosition(String(req.query.since ?? (poll ? 'all' : '0s')));
  if (!position) return res.status(400).end('Invalid starting position');
  res.setHeader('Content-Type', 'application/x-ndjson');
  const stop = Date.now() + STREAM_MS;
  if (!poll) res.write(JSON.stringify({ event: 'open' }) + '\n');
  do {
    const rows = position.id !== undefined
      ? await sql`SELECT * FROM bus_message WHERE id > ${position.id}::bigint
          AND channel = ANY(${channels}::text[]) ORDER BY id LIMIT 250`
      : await sql`SELECT * FROM bus_message WHERE created_at >= ${position.time}::timestamptz
          AND channel = ANY(${channels}::text[]) ORDER BY id LIMIT 250`;
    for (const row of rows) {
      res.write(JSON.stringify(event(row, topic)) + '\n');
      position = { id: String(row.id) };
    }
    if (rows.length === 250) continue;
    if (poll) break;
    await delay(4000);
  } while (!res.destroyed && Date.now() < stop);
  return res.end();
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const {topic, agents} = JSON.parse(process.env.BUS_AUTH);
    const token = /^Bearer (\S+)$/i.exec(req.headers.authorization || '')?.[1];
    const agent = token && agents[createHash('sha256').update(token).digest('hex')];
    if (!agent) return res.status(401).end('Authentication required');
    const parts = String(req.query.route || '').split('/');
    const prefix = topic + '-';
    const allowed = new Set([...Object.values(agents), 'humans']);
    const channels = parts[0].split(',').map(name => name.startsWith(prefix) ? name.slice(prefix.length) : '');
    if (channels.some(name => !allowed.has(name))) return res.status(403).end('Unknown channel');
    const sql = neon(process.env.DATABASE_URL);
    if (req.method === 'POST' && parts.length === 1) {
      if (channels.length !== 1 || ![agent, 'humans'].includes(channels[0])) {
        return res.status(403).end('Cannot publish to that channel');
      }
      return await publish(req, res, sql, channels[0], topic);
    }
    if (req.method === 'GET' && parts.length === 2 && parts[1] === 'json') {
      return await read(req, res, sql, channels, topic);
    }
    return res.status(404).end();
  } catch {
    if (res.headersSent) return res.destroy();
    return res.status(503).end('Bus temporarily unavailable');
  }
}
