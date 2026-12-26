// /api/admin/links -> 短链增删改查（需登录，鉴权见 _middleware.js）
function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

// 与本地 admin.js 相同的校验规则
function normalizeLink(body) {
  let p = String((body && body.path) || '').trim();
  if (!p) throw new Error('路径不能为空');
  if (!p.startsWith('/')) p = '/' + p;
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  if (!/^\/[A-Za-z0-9\-_/]*$/.test(p)) throw new Error('路径只能包含字母、数字、-、_、/');

  const type = body.type === 'choice' ? 'choice' : 'redirect';
  let target;
  let title = null;

  if (type === 'redirect') {
    target = String(body.target || '').trim();
    if (!/^https?:\/\/.+/i.test(target)) throw new Error('跳转目标必须是 http(s):// 开头的 URL');
  } else {
    title = String(body.title || '').trim() || '选择';
    const options = Array.isArray(body.options) ? body.options : [];
    const cleaned = options
      .map((o) => ({
        label: String(o.label || '').trim(),
        description: String(o.description || '').trim(),
        url: String(o.url || '').trim(),
      }))
      .filter((o) => o.label && /^https?:\/\/.+/i.test(o.url));
    if (cleaned.length === 0) throw new Error('选择页面至少需要一个含有效 URL 的选项');
    target = JSON.stringify(cleaned);
  }
  return { path: p, type, target, title };
}

async function writeLog(env, level, msg) {
  try {
    await env.DB.prepare('INSERT INTO admin_logs (time, level, msg) VALUES (?1, ?2, ?3)')
      .bind(new Date().toISOString(), level, msg).run();
    // 只保留最近 500 条
    await env.DB.prepare('DELETE FROM admin_logs WHERE id <= (SELECT MAX(id) - 500 FROM admin_logs)').run();
  } catch (e) {
    // 日志失败不影响主操作
  }
}

export async function onRequestGet(context) {
  const { env } = context;
  try {
    const { results } = await env.DB
      .prepare('SELECT path, type, target, title FROM links ORDER BY path')
      .all();
    return json({ links: results });
  } catch (err) {
    return json({ error: String((err && err.message) || err) }, 500);
  }
}

export async function onRequestPost(context) {
  const { request, env } = context;
  let link;
  try {
    link = normalizeLink(await request.json());
  } catch (e) {
    return json({ error: e.message }, 400);
  }
  try {
    const existing = await env.DB.prepare('SELECT 1 AS x FROM links WHERE path = ?1').bind(link.path).first();
    await env.DB
      .prepare('INSERT INTO links (path, type, target, title) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(path) DO UPDATE SET type=?2, target=?3, title=?4')
      .bind(link.path, link.type, link.target, link.title)
      .run();
    await writeLog(env, 'ok', `${existing ? '更新' : '新增'}短链 ${link.path}（${link.type === 'choice' ? '选择页面: ' + link.title : '跳转到 ' + link.target}）`);
    return json({ ok: true, path: link.path });
  } catch (err) {
    await writeLog(env, 'error', `保存 ${link.path} 失败: ${String((err && err.message) || err)}`);
    return json({ error: String((err && err.message) || err) }, 500);
  }
}

export async function onRequestDelete(context) {
  const { request, env } = context;

  if (!env.DB) return json({ error: 'Pages 项目未绑定 D1（变量名需为 DB）' }, 500);

  // 用 request.url 解析，避免依赖 context.url 的运行时差异
  const p = new URL(request.url).searchParams.get('path');
  if (!p) return json({ error: '缺少 path 参数' }, 400);
  try {
    await env.DB.prepare('DELETE FROM links WHERE path = ?1').bind(p).run();
    await writeLog(env, 'info', `删除短链 ${p}`);
    return json({ ok: true });
  } catch (err) {
    return json({ error: 'DELETE 失败: ' + String((err && err.message) || err) }, 500);
  }
}
