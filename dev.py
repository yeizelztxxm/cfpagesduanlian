# -*- coding: utf-8 -*-
"""本地开发模式服务器（模拟 Cloudflare Pages 行为）

启动：python dev.py   然后浏览器打开 http://127.0.0.1:8787

功能：
  1. 静态托管 frontend/ 目录（index.html / admin.html / vue.global.prod.js / admin-version.json）
  2. 任意未命中路径回退到 index.html（等同 _redirects 的 SPA 规则，/admin 301 到 /admin.html）
  3. /api/resolve?path=xxx  读取 .env 直连 Cloudflare D1 查询，并记录访问统计
  4. /api/admin/*  完整模拟线上管理后台（登录鉴权 + 增删改查 + 状态 + 日志 + 统计）

管理密码：.env 中的 ADMIN_PASSWORD（未配置时默认 "dev"，仅本地使用）
"""
import hashlib
import json
import os
import re
import sys
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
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

# ---- 管理后台鉴权（与 functions/api/admin/_middleware.js 同机制：sha256 Cookie）----
ADMIN_PASSWORD = os.environ.get('ADMIN_PASSWORD') or 'dev'
ADMIN_TOKEN = hashlib.sha256(ADMIN_PASSWORD.encode('utf-8')).hexdigest()
USING_DEFAULT_PASSWORD = not os.environ.get('ADMIN_PASSWORD')


def now_bj(fmt):
    return datetime.now(timezone(timedelta(hours=8))).strftime(fmt)


# ---- 写操作日志到 D1 admin_logs（与线上一致，数据互通）----
def write_log(level, msg):
    d1_query('CREATE TABLE IF NOT EXISTS admin_logs '
             '(id INTEGER PRIMARY KEY AUTOINCREMENT, time TEXT, level TEXT, msg TEXT)')
    d1_query('INSERT INTO admin_logs (time, level, msg) VALUES (?1, ?2, ?3)',
             [now_bj('%Y-%m-%d %H:%M:%S'), level, msg])
    d1_query('DELETE FROM admin_logs WHERE id NOT IN '
             '(SELECT id FROM admin_logs ORDER BY id DESC LIMIT 500)')


# ---- 校验并规范化短链（与 admin.js/线上 links.js 一致）----
def normalize_link(body):
    p = str(body.get('path', '')).strip()
    if not p:
        raise ValueError('路径不能为空')
    if not p.startswith('/'):
        p = '/' + p
    if len(p) > 1 and p.endswith('/'):
        p = p[:-1]
    if not re.match(r'^/[A-Za-z0-9\-_/]*$', p):
        raise ValueError('路径只能包含字母、数字、-、_、/')

    typ = 'choice' if body.get('type') == 'choice' else 'redirect'
    if typ == 'redirect':
        target = str(body.get('target', '')).strip()
        if not re.match(r'^https?://.+', target, re.IGNORECASE):
            raise ValueError('跳转目标必须是 http(s):// 开头的 URL')
        title = None
    else:
        title = str(body.get('title', '')).strip() or '选择'
        opts = []
        for o in (body.get('options') or []):
            label = str(o.get('label', '')).strip()
            desc = str(o.get('description', '')).strip()
            url_ = str(o.get('url', '')).strip()
            if label and re.match(r'^https?://.+', url_, re.IGNORECASE):
                opts.append({'label': label, 'description': desc, 'url': url_})
        if not opts:
            raise ValueError('选择页面至少需要一个含有效 URL 的选项')
        target = json.dumps(opts, ensure_ascii=False)
    return {'path': p, 'type': typ, 'target': target, 'title': title}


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


# ---- 记录一次访问（与 functions/api/resolve.js 的统计逻辑一致）----
def record_hit(path):
    now = datetime.now(timezone(timedelta(hours=8)))
    date = now.strftime('%Y-%m-%d')
    ts = now.strftime('%Y-%m-%d %H:%M:%S')
    d1_query('CREATE TABLE IF NOT EXISTS link_hits '
             '(path TEXT PRIMARY KEY, hits INTEGER NOT NULL DEFAULT 0, last_hit TEXT)')
    d1_query('CREATE TABLE IF NOT EXISTS link_daily '
             '(date TEXT NOT NULL, path TEXT NOT NULL, hits INTEGER NOT NULL DEFAULT 0, '
             'PRIMARY KEY (date, path))')
    d1_query('INSERT INTO link_hits (path, hits, last_hit) VALUES (?1, 1, ?2) '
             'ON CONFLICT(path) DO UPDATE SET hits = hits + 1, last_hit = ?2', [path, ts])
    d1_query('INSERT INTO link_daily (date, path, hits) VALUES (?1, ?2, 1) '
             'ON CONFLICT(date, path) DO UPDATE SET hits = hits + 1', [date, path])


class DevHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=FRONTEND, **kwargs)

    # 简短的请求日志
    def log_message(self, fmt, *args):
        print(f'{self.log_date_time_string()}  {args[0]}')

    # ---- 工具 ----
    def send_json(self, code, obj, extra_headers=None):
        data = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(data)))
        for k, v in (extra_headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def read_json_body(self):
        length = int(self.headers.get('Content-Length', 0) or 0)
        if length <= 0 or length > 1_000_000:
            return {}
        raw = self.rfile.read(length)
        try:
            return json.loads(raw.decode('utf-8'))
        except Exception:  # noqa: BLE001
            raise ValueError('JSON 解析失败')

    def is_authed(self):
        cookie = self.headers.get('Cookie', '')
        for part in cookie.split(';'):
            k, _, v = part.strip().partition('=')
            if k == 'admin_token' and v == ADMIN_TOKEN:
                return True
        return False

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        route = urllib.parse.unquote(parsed.path)

        # 1) 模拟 Pages Function：/api/resolve
        if route == '/api/resolve':
            return self.handle_resolve(parsed)

        # 2) 模拟线上管理后台：/api/admin/*
        if route.startswith('/api/admin/'):
            return self.handle_admin_get(route, parsed)

        # 3) 模拟 _redirects：/admin -> /admin.html
        if route == '/admin':
            self.send_response(301)
            self.send_header('Location', '/admin.html')
            self.end_headers()
            return

        # 4) 静态文件命中则直接服务，否则 SPA 回退到 index.html
        fs_path = os.path.normpath(os.path.join(FRONTEND, route.lstrip('/')))
        hit = os.path.isfile(fs_path) or (
            os.path.isdir(fs_path) and os.path.isfile(os.path.join(fs_path, 'index.html')))
        if not hit:
            self.path = '/index.html'
        return super().do_GET()

    def do_POST(self):
        route = urllib.parse.unquote(urllib.parse.urlparse(self.path).path)
        try:
            if route == '/api/admin/login':
                body = self.read_json_body()
                if str(body.get('password', '')) == ADMIN_PASSWORD:
                    cookie = (f'admin_token={ADMIN_TOKEN}; Path=/; HttpOnly; SameSite=Lax; Max-Age={7 * 24 * 3600}')
                    return self.send_json(200, {'ok': True}, {'Set-Cookie': cookie})
                return self.send_json(401, {'ok': False, 'error': '密码错误'})

            if route == '/api/admin/logout':
                return self.send_json(200, {'ok': True},
                                      {'Set-Cookie': 'admin_token=; Path=/; Max-Age=0'})

            if route == '/api/admin/links':
                if not self.is_authed():
                    return self.send_json(401, {'error': '未登录或登录已过期'})
                link = normalize_link(self.read_json_body())
                existing = d1_query('SELECT 1 AS x FROM links WHERE path = ?1', [link['path']])
                d1_query('INSERT INTO links (path, type, target, title) VALUES (?1, ?2, ?3, ?4) '
                         'ON CONFLICT(path) DO UPDATE SET type=?2, target=?3, title=?4',
                         [link['path'], link['type'], link['target'], link['title']])
                verb = '更新' if existing else '新增'
                desc = (f'选择页面: {link["title"]}' if link['type'] == 'choice'
                        else f'跳转到 {link["target"]}')
                try:
                    write_log('ok', f'{verb}短链 {link["path"]}（{desc}）')
                except Exception:  # noqa: BLE001
                    pass
                return self.send_json(200, {'ok': True, 'path': link['path']})
        except ValueError as e:
            return self.send_json(400, {'error': str(e)})
        except Exception as e:  # noqa: BLE001
            return self.send_json(500, {'error': str(e)})
        return self.send_json(404, {'error': 'Not Found'})

    def do_DELETE(self):
        parsed = urllib.parse.urlparse(self.path)
        route = urllib.parse.unquote(parsed.path)
        if route != '/api/admin/links':
            return self.send_json(404, {'error': 'Not Found'})
        if not self.is_authed():
            return self.send_json(401, {'error': '未登录或登录已过期'})
        p = urllib.parse.parse_qs(parsed.query).get('path', [''])[0]
        if not p:
            return self.send_json(400, {'error': '缺少 path 参数'})
        try:
            d1_query('DELETE FROM links WHERE path = ?1', [p])
            try:
                write_log('info', f'删除短链 {p}')
            except Exception:  # noqa: BLE001
                pass
            return self.send_json(200, {'ok': True})
        except Exception as e:  # noqa: BLE001
            return self.send_json(500, {'error': f'DELETE 失败: {e}'})

    def handle_admin_get(self, route, parsed):
        if route == '/api/admin/status':
            try:
                d1_query('CREATE TABLE IF NOT EXISTS links '
                         "(path TEXT PRIMARY KEY, type TEXT NOT NULL DEFAULT 'redirect', "
                         'target TEXT, title TEXT)')
                rows = d1_query('SELECT COUNT(*) AS n FROM links')
                return self.send_json(200, {'connected': True, 'count': rows[0]['n'] if rows else 0})
            except Exception as e:  # noqa: BLE001
                return self.send_json(200, {'connected': False, 'error': str(e)})

        # 其余接口均需登录（与线上 _middleware.js 一致）
        if not self.is_authed():
            return self.send_json(401, {'error': '未登录或登录已过期'})

        try:
            if route == '/api/admin/links':
                rows = d1_query('SELECT path, type, target, title FROM links ORDER BY path')
                return self.send_json(200, {'links': rows})

            if route == '/api/admin/logs':
                d1_query('CREATE TABLE IF NOT EXISTS admin_logs '
                         '(id INTEGER PRIMARY KEY AUTOINCREMENT, time TEXT, level TEXT, msg TEXT)')
                rows = d1_query('SELECT time, level, msg FROM admin_logs ORDER BY id DESC LIMIT 100')
                return self.send_json(200, {'logs': rows})

            if route == '/api/admin/stats':
                d1_query('CREATE TABLE IF NOT EXISTS link_hits '
                         '(path TEXT PRIMARY KEY, hits INTEGER NOT NULL DEFAULT 0, last_hit TEXT)')
                d1_query('CREATE TABLE IF NOT EXISTS link_daily '
                         '(date TEXT NOT NULL, path TEXT NOT NULL, hits INTEGER NOT NULL DEFAULT 0, '
                         'PRIMARY KEY (date, path))')
                today = now_bj('%Y-%m-%d')
                links = d1_query('SELECT COUNT(*) AS n FROM links')
                total = d1_query('SELECT COALESCE(SUM(hits), 0) AS total, COUNT(*) AS paths FROM link_hits')
                td = d1_query('SELECT COALESCE(SUM(hits), 0) AS n FROM link_daily WHERE date = ?1', [today])
                daily = d1_query('SELECT date, SUM(hits) AS hits FROM link_daily '
                                 'GROUP BY date ORDER BY date DESC LIMIT 7')
                top = d1_query('SELECT path, hits, last_hit FROM link_hits ORDER BY hits DESC LIMIT 10')
                return self.send_json(200, {
                    'ok': True,
                    'links': links[0]['n'] if links else 0,
                    'totalHits': total[0]['total'] if total else 0,
                    'activePaths': total[0]['paths'] if total else 0,
                    'todayHits': td[0]['n'] if td else 0,
                    'daily': list(reversed(daily)),
                    'top': top,
                })
        except Exception as e:  # noqa: BLE001
            return self.send_json(500, {'error': str(e)})
        return self.send_json(404, {'error': 'Not Found'})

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
                try:
                    record_hit(path)
                except Exception as e:  # noqa: BLE001 统计失败不影响跳转
                    print(f'[dev] 统计记录失败: {e}')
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
    if USING_DEFAULT_PASSWORD:
        print('   ⚠ 未配置 ADMIN_PASSWORD，管理后台密码使用默认值 "dev"')
    print('   短链示例: http://127.0.0.1:%s/byhzw/xjzh' % port)
    print('   管理后台: http://127.0.0.1:%s/admin.html' % port)
    print('   Ctrl+C 停止')
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print('\n已停止')


if __name__ == '__main__':
    main()
