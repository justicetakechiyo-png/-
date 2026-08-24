'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');
const { google } = require('googleapis');

const PORT = 3000;
const CREDENTIALS_PATH = path.join(__dirname, 'credentials.json');
const TOKEN_PATH = path.join(__dirname, 'token.json');
const SCOPES = ['https://www.googleapis.com/auth/calendar.readonly'];

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ── OAuth2 client setup ───────────────────────────────────────────────────────

const REDIRECT_URI = `http://localhost:${PORT}/oauth2callback`;

function loadCredentials() {
  if (!fs.existsSync(CREDENTIALS_PATH)) {
    console.error('❌ credentials.json が見つかりません。README.md の手順に従って作成してください。');
    process.exit(1);
  }
  const raw = JSON.parse(fs.readFileSync(CREDENTIALS_PATH, 'utf8'));
  const { client_id, client_secret } = raw.installed || raw.web;
  return new google.auth.OAuth2(client_id, client_secret, REDIRECT_URI);
}

const oauth2Client = loadCredentials();

if (fs.existsSync(TOKEN_PATH)) {
  const token = JSON.parse(fs.readFileSync(TOKEN_PATH, 'utf8'));
  oauth2Client.setCredentials(token);
}

oauth2Client.on('tokens', (tokens) => {
  const current = fs.existsSync(TOKEN_PATH)
    ? JSON.parse(fs.readFileSync(TOKEN_PATH, 'utf8'))
    : {};
  const merged = { ...current, ...tokens };
  fs.writeFileSync(TOKEN_PATH, JSON.stringify(merged, null, 2));
});

function isAuthenticated() {
  const creds = oauth2Client.credentials;
  return !!(creds && (creds.access_token || creds.refresh_token));
}

// ── Routes ────────────────────────────────────────────────────────────────────

app.get('/auth', (_req, res) => {
  const url = oauth2Client.generateAuthUrl({
    access_type: 'offline',
    scope: SCOPES,
    prompt: 'consent',
    redirect_uri: REDIRECT_URI,
  });
  res.redirect(url);
});

app.get('/oauth2callback', async (req, res) => {
  const { code, error } = req.query;
  if (error) return res.status(400).send(`認証エラー: ${error}`);
  try {
    const { tokens } = await oauth2Client.getToken({ code, redirect_uri: REDIRECT_URI });
    oauth2Client.setCredentials(tokens);
    fs.writeFileSync(TOKEN_PATH, JSON.stringify(tokens, null, 2));
    res.send(`
      <html><body style="font-family:sans-serif;text-align:center;padding:60px">
        <h2>✅ 認証が完了しました</h2>
        <p>このタブを閉じて、<a href="/">アプリに戻る</a>か再読み込みしてください。</p>
      </body></html>
    `);
  } catch (err) {
    res.status(500).send(`トークン取得エラー: ${err.message}`);
  }
});

app.get('/api/status', (_req, res) => {
  res.json({ authenticated: isAuthenticated() });
});

app.post('/api/freebusy', async (req, res) => {
  if (!isAuthenticated()) return res.status(401).json({ error: 'not_authenticated' });

  const { dateFrom, dateTo, duration = 60, mode = 'all' } = req.body;
  if (!dateFrom || !dateTo) return res.status(400).json({ error: 'dateFrom と dateTo は必須です' });

  try {
    const calendar = google.calendar({ version: 'v3', auth: oauth2Client });

    // Query freebusy from midnight JST of dateFrom to midnight JST after dateTo
    const timeMin = toJSTMidnightUTC(dateFrom);
    const timeMax = toJSTMidnightUTC(dateTo, true);

    const fbRes = await calendar.freebusy.query({
      requestBody: {
        timeMin: timeMin.toISOString(),
        timeMax: timeMax.toISOString(),
        timeZone: 'Asia/Tokyo',
        items: [{ id: 'primary' }],
      },
    });

    const busyIntervals = (fbRes.data.calendars.primary.busy || []).map(b => ({
      start: new Date(b.start),
      end: new Date(b.end),
    }));

    const slots = computeFreeSlots(dateFrom, dateTo, duration, mode, busyIntervals);
    res.json({ slots });
  } catch (err) {
    console.error(err);
    if (err.message?.includes('invalid_grant') || err.message?.includes('Token has been expired')) {
      // トークン期限切れ → 削除して再認証を促す
      if (fs.existsSync(TOKEN_PATH)) fs.unlinkSync(TOKEN_PATH);
      oauth2Client.setCredentials({});
      return res.status(401).json({ error: 'not_authenticated' });
    }
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/message', (req, res) => {
  const { slots = [], style = 'business' } = req.body;
  if (slots.length === 0) return res.status(400).json({ error: 'スロットを選択してください' });

  const message = generateMessage(slots, style);
  res.json({ message });
});

// ── Free slot computation ─────────────────────────────────────────────────────

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

function toJSTMidnightUTC(dateStr, nextDay = false) {
  // dateStr: "YYYY-MM-DD"
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + (nextDay ? 1 : 0)));
  return new Date(dt.getTime() - JST_OFFSET_MS);
}

function jstDayOfWeek(utcDate) {
  // 0=Sun,1=Mon,...,6=Sat in JST
  const jstMs = utcDate.getTime() + JST_OFFSET_MS;
  return new Date(jstMs).getUTCDay();
}

function jstHourMin(utcDate) {
  const jstMs = utcDate.getTime() + JST_OFFSET_MS;
  const d = new Date(jstMs);
  return { h: d.getUTCHours(), m: d.getUTCMinutes() };
}

function buildWindowsForDay(dateStr, mode) {
  // Returns array of { start: Date(UTC), end: Date(UTC), tag }
  const [y, mo, d] = dateStr.split('-').map(Number);
  const dayStartUtc = new Date(Date.UTC(y, mo - 1, d) - JST_OFFSET_MS);
  const dow = jstDayOfWeek(dayStartUtc);

  const makeWindow = (startH, endH, tag) => ({
    start: new Date(dayStartUtc.getTime() + startH * 3600000),
    end:   new Date(dayStartUtc.getTime() + endH   * 3600000),
    tag,
  });

  const windows = [];

  if (mode === 'anytime') {
    windows.push(makeWindow(9, 22, 'anytime'));
  } else {
    if (mode === 'night' || mode === 'all') {
      windows.push(makeWindow(18, 22, 'night'));
    }
    if ((mode === 'weekday_noon' || mode === 'all') && dow >= 1 && dow <= 5) {
      windows.push(makeWindow(11, 14, 'noon'));
    }
    if ((mode === 'saturday_eve' || mode === 'all') && dow === 6) {
      windows.push(makeWindow(16, 22, 'saturday'));
    }
  }

  return windows;
}

function subtractBusy(windowStart, windowEnd, busyIntervals) {
  // Returns array of free { start, end } within window after removing busy intervals
  let freeBlocks = [{ start: windowStart, end: windowEnd }];

  for (const busy of busyIntervals) {
    const next = [];
    for (const block of freeBlocks) {
      if (busy.end <= block.start || busy.start >= block.end) {
        next.push(block);
      } else {
        if (busy.start > block.start) next.push({ start: block.start, end: busy.start });
        if (busy.end < block.end)    next.push({ start: busy.end,   end: block.end });
      }
    }
    freeBlocks = next;
  }

  return freeBlocks;
}

function formatLabel(utcStart, utcEnd) {
  const DOW_JA = ['日', '月', '火', '水', '木', '金', '土'];
  const jstStart = new Date(utcStart.getTime() + JST_OFFSET_MS);
  const jstEnd   = new Date(utcEnd.getTime()   + JST_OFFSET_MS);
  const m = jstStart.getUTCMonth() + 1;
  const d = jstStart.getUTCDate();
  const dow = DOW_JA[jstStart.getUTCDay()];
  const sh = String(jstStart.getUTCHours()).padStart(2, '0');
  const sm = String(jstStart.getUTCMinutes()).padStart(2, '0');
  const eh = String(jstEnd.getUTCHours()).padStart(2, '0');
  const em = String(jstEnd.getUTCMinutes()).padStart(2, '0');
  return `${m}月${d}日(${dow}) ${sh}:${sm}〜${eh}:${em}`;
}

function formatISO(utcDate) {
  const jstDate = new Date(utcDate.getTime() + JST_OFFSET_MS);
  const y  = jstDate.getUTCFullYear();
  const mo = String(jstDate.getUTCMonth() + 1).padStart(2, '0');
  const d  = String(jstDate.getUTCDate()).padStart(2, '0');
  const h  = String(jstDate.getUTCHours()).padStart(2, '0');
  const mi = String(jstDate.getUTCMinutes()).padStart(2, '0');
  return `${y}-${mo}-${d}T${h}:${mi}:00+09:00`;
}

function dateRange(from, to) {
  const dates = [];
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  let cur = new Date(Date.UTC(fy, fm - 1, fd));
  const end = new Date(Date.UTC(ty, tm - 1, td));
  while (cur <= end) {
    const y = cur.getUTCFullYear();
    const m = String(cur.getUTCMonth() + 1).padStart(2, '0');
    const d = String(cur.getUTCDate()).padStart(2, '0');
    dates.push(`${y}-${m}-${d}`);
    cur = new Date(cur.getTime() + 86400000);
  }
  return dates;
}

function computeFreeSlots(dateFrom, dateTo, durationMin, mode, busyIntervals) {
  const slots = [];
  const durationMs = durationMin * 60000;

  for (const dateStr of dateRange(dateFrom, dateTo)) {
    const windows = buildWindowsForDay(dateStr, mode);

    for (const win of windows) {
      const freeBlocks = subtractBusy(win.start, win.end, busyIntervals);

      for (const block of freeBlocks) {
        // 所要時間以上の空きブロックのみ表示（1つのまとまりとして）
        if (block.end.getTime() - block.start.getTime() >= durationMs) {
          slots.push({
            start: formatISO(block.start),
            end:   formatISO(block.end),
            label: formatLabel(block.start, block.end),
            tag:   win.tag,
          });
        }
      }
    }
  }

  // Sort by start time
  slots.sort((a, b) => a.start.localeCompare(b.start));
  return slots;
}

// ── Message generation ────────────────────────────────────────────────────────

function groupByDay(slots) {
  const map = new Map();
  for (const slot of slots) {
    const spaceIdx = slot.label.indexOf(' ');
    const day  = slot.label.slice(0, spaceIdx);
    const time = slot.label.slice(spaceIdx + 1);
    if (!map.has(day)) map.set(day, []);
    map.get(day).push(time);
  }
  return [...map.entries()].map(([day, times]) => `${day} ${times.join('、')}`);
}

function generateMessage(slots, style) {
  const grouped = groupByDay(slots);

  if (style === 'business') {
    const list = grouped.map(l => `・${l}`).join('\n');
    return `お世話になっております。\n日程のご調整をお願いしたく、以下の候補日程をご提案申し上げます。\n\n${list}\n\nご都合のよろしい日程をお知らせいただけますと幸いです。\n何卒よろしくお願い申し上げます。`;
  }

  if (style === 'casual') {
    const list = grouped.map(l => `[x] ${l}`).join('\n');
    return `お疲れさまです！\n以下の日程はいかがでしょうか？\n\n${list}\n\nご都合いかがですか？`;
  }

  // simple
  const list = grouped.join('\n');
  return `候補日程：\n\n${list}`;
}

// ── Start server ──────────────────────────────────────────────────────────────

app.listen(PORT, '127.0.0.1', () => {
  console.log(`\n🗓  Calendar Scheduler 起動中 → http://localhost:${PORT}`);
  if (!isAuthenticated()) {
    console.log(`\n⚠️  未認証です。ブラウザで以下のURLを開いてGoogleアカウントと連携してください：`);
    console.log(`   http://localhost:${PORT}/auth\n`);
  } else {
    console.log('✅ Google認証済み。アプリをご利用いただけます。\n');
  }
});
