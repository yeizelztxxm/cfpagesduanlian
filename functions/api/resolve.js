// Cloudflare Pages Function：运行时查询 D1 短链
// 部署：随 Pages 项目自动加载（无需单独部署 Worker），
// 需在 Pages 项目 Settings -> Functions -> D1 绑定中把 astation-hp-db 绑定为变量名 DB
// （或仓库根目录 wrangler.toml 中配置 [[d1_databases]] binding = "DB"）

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

export async function onRequestGet(context) {
  const { env, request } = context;
  const path = new URL(request.url).searchParams.get('path') || '';

  if (!env.DB) {
    return json({ ok: false, error: 'Pages 项目未绑定 D1（变量名需为 DB）' }, 500);
  }

  try {
    // path 为空：返回全部短链，供主页面展示
    if (path === '' || path === '/') {
      const { results } = await env.DB
        .prepare('SELECT path, type, target, title FROM links ORDER BY path')
        .all();
      return json({ ok: true, links: results });
    }

    const row = await env.DB
      .prepare('SELECT path, type, target, title FROM links WHERE path = ?1')
      .bind(path)
      .first();

    if (!row) return json({ ok: false, error: 'not found' }, 404);

    // 记录访问统计（waitUntil 异步写入，不阻塞跳转响应）
    const bj = new Date(Date.now() + 8 * 3600 * 1000);
    const date = bj.toISOString().slice(0, 10);
    const time = bj.toISOString().slice(0, 19).replace('T', ' ');
    context.waitUntil(
      env.DB.batch([
        env.DB.prepare('CREATE TABLE IF NOT EXISTS link_hits (path TEXT PRIMARY KEY, hits INTEGER NOT NULL DEFAULT 0, last_hit TEXT)'),
        env.DB.prepare('CREATE TABLE IF NOT EXISTS link_daily (date TEXT NOT NULL, path TEXT NOT NULL, hits INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (date, path))'),
        env.DB.prepare('INSERT INTO link_hits (path, hits, last_hit) VALUES (?1, 1, ?2) ON CONFLICT(path) DO UPDATE SET hits = hits + 1, last_hit = ?2').bind(path, time),
        env.DB.prepare('INSERT INTO link_daily (date, path, hits) VALUES (?1, ?2, 1) ON CONFLICT(date, path) DO UPDATE SET hits = hits + 1').bind(date, path),
      ]).catch(() => {})
    );

    return json({ ok: true, link: row });
  } catch (err) {
    return json({ ok: false, error: String((err && err.message) || err) }, 500);
  }
}
