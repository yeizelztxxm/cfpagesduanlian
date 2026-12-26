// /api/admin/* 统一鉴权：校验 HttpOnly Cookie（登录接口除外）
// 密码在 Pages 环境变量 ADMIN_PASSWORD 中配置（Settings -> Environment variables）
// 更强保护建议叠加 Cloudflare Access（Zero Trust）

async function sha256Hex(s) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function jsonError(message, status) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

export async function onRequest(context) {
  const { request, next, env } = context;
  const url = new URL(request.url);

  // 登录/登出接口本身不需要已登录
  if (url.pathname.endsWith('/login') || url.pathname.endsWith('/logout')) {
    return next();
  }

  if (!env.ADMIN_PASSWORD) {
    return jsonError('服务端未配置 ADMIN_PASSWORD 环境变量', 500);
  }

  const cookie = request.headers.get('Cookie') || '';
  const m = cookie.match(/(?:^|;\s*)admin_token=([a-f0-9]{64})/);
  const token = m && m[1];

  if (token && token === (await sha256Hex(env.ADMIN_PASSWORD))) {
    return next();
  }
  return jsonError('unauthorized', 401);
}
