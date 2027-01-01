// GET /api/admin/stats  访问统计汇总（受 _middleware.js 鉴权保护）
function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

export async function onRequestGet(context) {
  const { env } = context;
  if (!env.DB) return json({ ok: false, error: 'Pages 项目未绑定 D1（变量名需为 DB）' }, 500);

  try {
    // 自愈建表（正常情况 resolve.js 首次记录时已创建）
    await env.DB.batch([
      env.DB.prepare('CREATE TABLE IF NOT EXISTS link_hits (path TEXT PRIMARY KEY, hits INTEGER NOT NULL DEFAULT 0, last_hit TEXT)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS link_daily (date TEXT NOT NULL, path TEXT NOT NULL, hits INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (date, path))'),
    ]);

    const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
    const results = await env.DB.batch([
      env.DB.prepare('SELECT COUNT(*) AS n FROM links'),
      env.DB.prepare('SELECT COALESCE(SUM(hits), 0) AS total, COUNT(*) AS paths FROM link_hits'),
      env.DB.prepare('SELECT COALESCE(SUM(hits), 0) AS n FROM link_daily WHERE date = ?1').bind(today),
      env.DB.prepare('SELECT date, SUM(hits) AS hits FROM link_daily GROUP BY date ORDER BY date DESC LIMIT 7'),
      env.DB.prepare('SELECT path, hits, last_hit FROM link_hits ORDER BY hits DESC LIMIT 10'),
    ]);

    const daily = (results[3].results || []).slice().reverse();
    return json({
      ok: true,
      links: results[0].results[0] ? results[0].results[0].n : 0,
      totalHits: results[1].results[0] ? results[1].results[0].total : 0,
      activePaths: results[1].results[0] ? results[1].results[0].paths : 0,
      todayHits: results[2].results[0] ? results[2].results[0].n : 0,
      daily: daily.map((d) => ({ date: d.date, hits: d.hits })),
      top: results[4].results || [],
    });
  } catch (err) {
    return json({ ok: false, error: String((err && err.message) || err) }, 500);
  }
}
