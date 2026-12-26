// GET /api/admin/status -> D1 连接状态 + 短链数量（顺带初始化日志表）
function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

export async function onRequestGet(context) {
  const { env } = context;
  try {
    await env.DB
      .prepare('CREATE TABLE IF NOT EXISTS admin_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, time TEXT, level TEXT, msg TEXT)')
      .run();
    const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM links').first();
    return json({ connected: true, count: row ? row.n : 0 });
  } catch (err) {
    return json({ connected: false, error: String((err && err.message) || err) });
  }
}
