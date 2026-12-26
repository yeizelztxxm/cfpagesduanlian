// POST /api/admin/logout -> 清除 admin_token Cookie
export async function onRequestPost() {
  return new Response(JSON.stringify({ ok: true }), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Set-Cookie': 'admin_token=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0',
    },
  });
}
