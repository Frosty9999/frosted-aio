// Streaming stats for the "Viewers" and "Followers" overlay items.
//  Twitch: live viewers, followers and stream uptime from decapi.me (a free public service, no account;
//          it only receives the channel name).
//  YouTube: subscribers from the YouTube Data API with the user's own API key. (Live viewer counts
//          would need far more API quota than a free key has, so they aren't shown.)

const UA = 'Frosted-AIO (+https://github.com/Frosty9999/frosted-aio)';

async function text(url) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 15000);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: ctrl.signal });
    const body = (await r.text()).trim();
    if (!r.ok) throw new Error(`${r.status} ${body.slice(0, 120)}`);
    return body;
  } finally {
    clearTimeout(t);
  }
}

const cleanChannel = (c) => String(c || '').trim().replace(/^https?:\/\/(www\.)?(twitch\.tv|youtube\.com)\//i, '').replace(/\/.*$/, '');

/** { platform, channel, live, viewers, followers, uptime, error } */
async function fetchStream({ platform, channel, youtubeKey }) {
  const ch = cleanChannel(channel);
  if (!ch) return { platform, channel: '', error: 'No channel set' };
  if (platform === 'youtube') {
    if (!youtubeKey) return { platform, channel: ch, error: 'Needs a YouTube API key' };
    const q = /^UC[\w-]{22}$/.test(ch) ? `id=${encodeURIComponent(ch)}` : `forHandle=${encodeURIComponent(ch.startsWith('@') ? ch : '@' + ch)}`;
    const body = JSON.parse(await text(`https://www.googleapis.com/youtube/v3/channels?part=statistics&${q}&key=${encodeURIComponent(youtubeKey)}`));
    const st = body.items?.[0]?.statistics;
    if (!st) return { platform, channel: ch, error: 'Channel not found' };
    return { platform, channel: ch, live: null, viewers: null, followers: st.hiddenSubscriberCount ? null : Number(st.subscriberCount) };
  }
  const name = encodeURIComponent(ch.toLowerCase());
  const [viewers, followers, uptime] = await Promise.all([
    text(`https://decapi.me/twitch/viewercount/${name}`),
    text(`https://decapi.me/twitch/followcount/${name}`),
    text(`https://decapi.me/twitch/uptime/${name}`).catch(() => '')
  ]);
  const v = /^\d+$/.test(viewers) ? Number(viewers) : null;
  const f = /^\d+$/.test(followers) ? Number(followers) : null;
  if (v === null && f === null) return { platform, channel: ch, error: viewers.slice(0, 80) || 'Channel not found' };
  return { platform, channel: ch, live: v !== null, viewers: v, followers: f, uptime: v !== null ? uptime : '' };
}

/** 5625 -> "5,625", 56230 -> "56.2K", 11284932 -> "11.3M" */
function shortCount(n) {
  if (n === null || n === undefined || !Number.isFinite(n)) return '--';
  if (n < 10000) return n.toLocaleString('en-US');
  if (n < 1e6) return `${(n / 1e3).toFixed(n < 1e5 ? 1 : 0)}K`;
  return `${(n / 1e6).toFixed(n < 1e7 ? 2 : 1)}M`;
}

module.exports = { fetchStream, shortCount, cleanChannel };
