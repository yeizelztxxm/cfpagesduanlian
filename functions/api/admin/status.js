// GET /api/admin/status -> D1 连接状态 + 短链数量（顺带初始化日志表）
function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

export async function onRequestGet(context) {
  const { env } = context;
  if (!env.DB) {
    return json({ connected: false, error: 'Pages 项目未绑定 D1（变量名需为 DB）' });
  }
  try {
    // 顺带自愈：绑定的库里若还没有这两张表，自动创建
    await env.DB
      .prepare('CREATE TABLE IF NOT EXISTS links (path TEXT PRIMARY KEY, type TEXT NOT NULL DEFAULT \'redirect\', target TEXT, title TEXT)')
      .run();
    await env.DB
      .prepare('CREATE TABLE IF NOT EXISTS admin_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, time TEXT, level TEXT, msg TEXT)')
      .run();
    const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM links').first();
    return json({ connected: true, count: row ? row.n : 0 });
  } catch (err) {
    return json({ connected: false, error: String((err && err.message) || err) });
  }
}
