# -*- coding: utf-8 -*-
"""本地开发模式服务器（模拟 Cloudflare Pages 行为）

启动：python dev.py   然后浏览器打开 http://127.0.0.1:8787

功能：
  1. 静态托管 frontend/ 目录（index.html / admin.html / vue.global.prod.js / admin-version.json）
  2. 任意未命中路径回退到 index.html（等同 _redirects 的 SPA 规则，/admin 301 到 /admin.html）
  3. /api/resolve?path=xxx  读取 .env 直连 Cloudflare D1 查询，行为与 functions/api/resolve.js 一致

注意：/api/admin/*（线上管理后台接口）本服务器不模拟，本地管理请用 node admin.js
"""
import json
import os
import re
import sys
import urllib.parse
import urllib.request
from http.server import HTTPServer, SimpleHTTPRequestHandler

BASE = os.path.dirname(os.path.abspath(__file__))
FRONTEND = os.path.join(BASE, 'frontend')


# ---- 读取 .env（不覆盖已有环境变量）----
def load_env():
    env_file = os.path.join(BASE, '.env')
    if os.path.exists(env_file):
        with open(env_file, encoding='utf-8') as f:
            for line in f:
                m = re.match(r'^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$', line)
                if m and m.group(1) not in os.environ:
                    os.environ[m.group(1)] = m.group(2).strip('"\'')


load_env()
CF_API_TOKEN = os.environ.get('CF_API_TOKEN', '')
CF_ACCOUNT_ID = os.environ.get('CF_ACCOUNT_ID', '')
CF_DATABASE_ID = os.environ.get('CF_DATABASE_ID', '')

if not (CF_API_TOKEN and CF_ACCOUNT_ID and CF_DATABASE_ID):
    sys.exit('缺少 .env 配置：CF_API_TOKEN / CF_ACCOUNT_ID / CF_DATABASE_ID')

D1_URL = ('https://api.cloudflare.com/client/v4/accounts/'
          f'{CF_ACCOUNT_ID}/d1/database/{CF_DATABASE_ID}/query')


# ---- 直连 D1 REST API 查询 ----
def d1_query(sql, params=None):
    body = json.dumps({'sql': sql, 'params': params or []}).encode('utf-8')
    req = urllib.request.Request(D1_URL, data=body, method='POST', headers={
        'Authorization': f'Bearer {CF_API_TOKEN}',
        'Content-Type': 'application/json',
    })
    with urllib.request.urlopen(req, timeout=20) as resp:
        payload = json.loads(resp.read().decode('utf-8'))
    if not payload.get('success'):
        errs = payload.get('errors') or []
        raise RuntimeError('; '.join(e.get('message', '') for e in errs) or 'D1 查询失败')
    result = (payload.get('result') or [{}])[0]
    return result.get('results') or []


class DevHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=FRONTEND, **kwargs)

    # 简短的请求日志
    def log_message(self, fmt, *args):
        print(f'{self.log_date_time_string()}  {args[0]}')

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        route = urllib.parse.unquote(parsed.path)

        # 1) 模拟 Pages Function：/api/resolve
        if route == '/api/resolve':
            return self.handle_resolve(parsed)

        # 2) 模拟 _redirects：/admin -> /admin.html
        if route == '/admin':
            self.send_response(301)
            self.send_header('Location', '/admin.html')
            self.end_headers()
            return

        # 3) 静态文件命中则直接服务，否则 SPA 回退到 index.html
        fs_path = os.path.normpath(os.path.join(FRONTEND, route.lstrip('/')))
        hit = os.path.isfile(fs_path) or (
            os.path.isdir(fs_path) and os.path.isfile(os.path.join(fs_path, 'index.html')))
        if not hit:
            self.path = '/index.html'
        return super().do_GET()

    def handle_resolve(self, parsed):
        qs = urllib.parse.parse_qs(parsed.query)
        path = (qs.get('path') or [''])[0]

        def send(code, obj):
            data = json.dumps(obj, ensure_ascii=False).encode('utf-8')
            self.send_response(code)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        try:
            if path in ('', '/'):
                rows = d1_query('SELECT path, type, target, title FROM links ORDER BY path')
                return send(200, {'ok': True, 'links': rows})
            rows = d1_query(
                'SELECT path, type, target, title FROM links WHERE path = ?1', [path])
            if rows:
                return send(200, {'ok': True, 'link': rows[0]})
            return send(404, {'ok': False, 'error': '短链不存在'})
        except Exception as e:  # noqa: BLE001 开发服务器统一回 500
            return send(500, {'ok': False, 'error': f'D1 查询失败: {e}'})


def main():
    port = int(os.environ.get('DEV_PORT', '8787'))
    server = HTTPServer(('127.0.0.1', port), DevHandler)
    print(f'🎀 开发模式已启动: http://127.0.0.1:{port}')
    print(f'   静态目录: {FRONTEND}')
    print(f'   D1 数据库: {CF_DATABASE_ID}')
    print('   短链示例: http://127.0.0.1:%s/byhzw/xjzh' % port)
    print('   Ctrl+C 停止')
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print('\n已停止')


if __name__ == '__main__':
    main()
