// GET /api/admin/logs -> 最近 200 条操作日志（存于 D1 admin_logs 表）
function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

export async function onRequestGet(context) {
  const { env } = context;
  try {
    const { results } = await env.DB
      .prepare('SELECT time, level, msg FROM admin_logs ORDER BY id DESC LIMIT 200')
      .all();
    const logs = results.map((r) => ({
      time: r.time ? String(r.time).slice(11, 19) : '',
      level: r.level || 'info',
      msg: r.msg || '',
    }));
    return json({ logs });
  } catch (err) {
    return json({ logs: [], error: String((err && err.message) || err) });
  }
}
