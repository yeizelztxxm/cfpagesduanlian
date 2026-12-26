// 短链后台管理面板（零依赖 Node 服务 + Vue 3 前端，直连 Cloudflare D1，无需 Worker）
// 启动：node admin.js  然后浏览器打开 http://127.0.0.1:8788
// 说明：浏览器无法直接调用 D1 REST API（Cloudflare API 不支持 CORS），
// 因此由本服务代理读写 D1，Token 只留在服务端 .env 中。
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

// ---- 加载 .env（与 build.js 相同逻辑，不覆盖已有环境变量）----
const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf-8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env)) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
}

const { CF_API_TOKEN, CF_ACCOUNT_ID, CF_DATABASE_ID } = process.env;
if (!CF_API_TOKEN || !CF_ACCOUNT_ID || !CF_DATABASE_ID) {
  console.error('缺少 .env 配置：CF_API_TOKEN / CF_ACCOUNT_ID / CF_DATABASE_ID');
  process.exit(1);
}

const D1_URL = `https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/d1/database/${CF_DATABASE_ID}/query`;

// ---- 操作日志（内存环形缓冲，保留最近 200 条）----
const LOG_LIMIT = 200;
const logs = [];
function addLog(level, msg) {
  logs.push({ time: new Date().toLocaleTimeString('zh-CN', { hour12: false }), level, msg });
  if (logs.length > LOG_LIMIT) logs.shift();
  console.log(`[${level}] ${msg}`);
}

// D1 需要写权限的 Token（Account -> D1 -> Edit）
async function d1Query(sql, params = []) {
  const resp = await fetch(D1_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${CF_API_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ sql, params }),
  });
  const payload = await resp.json().catch(() => null);
  if (!resp.ok || !payload || payload.success !== true) {
    const msg = (payload && payload.errors ? payload.errors.map((e) => e.message).join('; ') : '') || `HTTP ${resp.status}`;
    throw new Error(msg);
  }
  return (payload.result && payload.result[0] && payload.result[0].results) || [];
}

// ---- 校验并规范化一条短链 ----
function normalizeLink(body) {
  let p = String(body.path || '').trim();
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

// ---- 页面（Vue 3，二次元皮肤，与 frontend/admin.html 同款风格）----
const PAGE = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>夜瑗yeizny短链管理后台</title>
<script src="/vue.global.prod.js"></script>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }

  body {
    font-family: "PingFang SC", -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
    color: #5b4a6b; padding: 2rem 1rem;
    background: linear-gradient(135deg, #fdf2f8 0%, #f3e8ff 45%, #e0f2fe 100%);
    background-attachment: fixed;
    min-height: 100vh; overflow-x: hidden;
  }

  /* ===== 漂浮装饰 ===== */
  .deco { position: fixed; z-index: 0; pointer-events: none; user-select: none;
    filter: drop-shadow(0 4px 10px rgba(244,114,182,.25)); animation: float 7s ease-in-out infinite; }
  .deco.d1 { top: 7%;  left: 5%;  font-size: 1.9rem; animation-delay: 0s; }
  .deco.d2 { top: 14%; right: 7%; font-size: 1.5rem; animation-delay: 1.2s; }
  .deco.d3 { top: 52%; left: 3%;  font-size: 1.3rem; animation-delay: 2.4s; }
  .deco.d4 { bottom: 15%; right: 5%; font-size: 2rem; animation-delay: .6s; }
  .deco.d5 { top: 34%; right: 14%; font-size: 1rem;  animation-delay: 3s; }
  .deco.d6 { bottom: 28%; left: 9%; font-size: 1.1rem; animation-delay: 1.8s; }
  @keyframes float {
    0%, 100% { transform: translateY(0) rotate(-4deg); }
    50%      { transform: translateY(-14px) rotate(6deg); }
  }

  /* ===== 极光光斑 ===== */
  body::before, body::after {
    content: ""; position: fixed; z-index: 0; border-radius: 50%;
    filter: blur(90px); opacity: .5; pointer-events: none;
  }
  body::before { width: 420px; height: 420px; top: -120px; right: -100px;
    background: radial-gradient(circle, #f9a8d4, transparent 70%); }
  body::after  { width: 380px; height: 380px; bottom: -120px; left: -100px;
    background: radial-gradient(circle, #a5b4fc, transparent 70%); }

  .container { position: relative; z-index: 1; max-width: 960px; margin: 0 auto; }
  header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 1.5rem; flex-wrap: wrap; gap: .8rem; }
  h1 {
    font-size: 1.5rem; font-weight: 800; letter-spacing: .02em;
    background: linear-gradient(90deg, #ec4899, #a855f7, #60a5fa);
    -webkit-background-clip: text; background-clip: text; color: transparent;
  }
  .head-right { display: flex; align-items: center; gap: .8rem; flex-wrap: wrap; }

  /* ===== 数据库连接状态 ===== */
  .db-status {
    display: inline-flex; align-items: center; gap: .5rem;
    padding: .45rem 1rem; border-radius: 999px; font-size: .85rem; font-weight: 600;
    background: rgba(255,255,255,.7); color: #9d8bb0;
    border: 1px solid rgba(255,255,255,.9); box-shadow: 0 4px 14px rgba(236,72,153,.08);
    backdrop-filter: blur(10px); -webkit-backdrop-filter: blur(10px);
  }
  .db-status .dot { width: .6rem; height: .6rem; border-radius: 50%; background: #cbb8d9; }
  .db-status.on { background: #ecfdf5; color: #059669; border-color: #a7f3d0; }
  .db-status.on .dot { background: #34d399; box-shadow: 0 0 0 3px rgba(52,211,153,.2); animation: breathe 2s ease-in-out infinite; }
  .db-status.off { background: #fff1f2; color: #e11d48; border-color: #fecdd3; }
  .db-status.off .dot { background: #fb7185; }
  @keyframes breathe { 0%, 100% { transform: scale(1); } 50% { transform: scale(1.3); } }

  /* ===== 玻璃卡片 ===== */
  .card {
    background: rgba(255,255,255,.72);
    backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);
    border: 1px solid rgba(255,255,255,.9);
    border-radius: 1.25rem; box-shadow: 0 8px 24px rgba(236,72,153,.10);
    padding: 1.5rem; margin-bottom: 1.5rem; transition: box-shadow .25s ease;
  }
  .card:hover { box-shadow: 0 12px 30px rgba(168,85,247,.14); }
  .card h2 { font-size: 1.05rem; margin-bottom: 1rem; color: #7c3aed; }
  .card h2::before { content: "✦ "; color: #f472b6; }

  /* ===== 表格 ===== */
  table { width: 100%; border-collapse: collapse; font-size: .9rem; }
  th, td { text-align: left; padding: .65rem .5rem; border-bottom: 1px solid rgba(236,72,153,.10); vertical-align: top; }
  th { color: #a78bfa; font-weight: 600; }
  tr:last-child td { border-bottom: none; }
  td.path { font-family: Consolas, monospace; white-space: nowrap; color: #db2777; }
  td.target { word-break: break-all; color: #7a6a8a; }
  .badge { padding: .18rem .6rem; border-radius: 999px; font-size: .75rem; font-weight: 600; }
  .badge.redirect { background: #dbeafe; color: #3b82f6; }
  .badge.choice   { background: #fce7f3; color: #ec4899; }

  /* ===== 表单 ===== */
  label { display: block; font-size: .85rem; color: #9d8bb0; margin: .8rem 0 .3rem; }
  input[type=text], input[type=password], select {
    width: 100%; padding: .6rem .8rem; border: 1.5px solid rgba(196,181,253,.5); border-radius: .8rem;
    font-size: .9rem; background: rgba(255,255,255,.85); color: #5b4a6b; transition: all .2s ease;
  }
  input::placeholder { color: #cbb8d9; }
  input:focus, select:focus { outline: none; border-color: #f472b6; box-shadow: 0 0 0 3px rgba(244,114,182,.15); }
  .row { display: flex; gap: 1rem; flex-wrap: wrap; }
  .row > div { flex: 1; min-width: 200px; }

  /* ===== 按钮 ===== */
  button {
    padding: .6rem 1.3rem; border: none; border-radius: 999px; cursor: pointer;
    font-size: .9rem; font-weight: 600; color: #fff;
    background: linear-gradient(120deg, #f472b6, #a855f7);
    box-shadow: 0 5px 14px rgba(236,72,153,.3); transition: all .25s ease;
  }
  button:hover { transform: translateY(-2px); box-shadow: 0 8px 20px rgba(168,85,247,.35); }
  button:disabled { opacity: .5; cursor: not-allowed; transform: none; }
  button.secondary { background: rgba(255,255,255,.9); color: #7c3aed; border: 1.5px solid #e9d5ff; box-shadow: none; }
  button.secondary:hover { background: #faf5ff; border-color: #d8b4fe; }
  button.danger { background: transparent; color: #fb7185; padding: .2rem .5rem; border-radius: .5rem; box-shadow: none; transform: none; }
  button.danger:hover { background: #fff1f2; }
  button.edit { background: transparent; color: #60a5fa; padding: .2rem .5rem; border-radius: .5rem; box-shadow: none; transform: none; }
  button.edit:hover { background: #eff6ff; }

  .actions { display: flex; gap: .6rem; margin-top: 1.2rem; align-items: center; flex-wrap: wrap; }
  .opt-row { display: flex; gap: .5rem; margin-bottom: .5rem; align-items: center; }
  .opt-row input { flex: 1; min-width: 0; }
  .status-msg { font-size: .85rem; font-weight: 600; }
  .status-msg.ok { color: #10b981; }
  .status-msg.err { color: #f43f5e; }
  .empty { color: #cbb8d9; text-align: center; padding: 1rem; }

  /* ===== 日志 ===== */
  .log-list { font-family: Consolas, monospace; font-size: .8rem; max-height: 260px; overflow: auto; }
  .log-item { display: flex; gap: .8rem; padding: .35rem .2rem; border-bottom: 1px dashed rgba(236,72,153,.12); }
  .log-item:last-child { border-bottom: none; }
  .log-time { color: #b8a6c9; white-space: nowrap; }
  .log-level { white-space: nowrap; font-weight: 700; }
  .log-item.info .log-level { color: #60a5fa; }
  .log-item.ok .log-level { color: #34d399; }
  .log-item.warn .log-level { color: #fbbf24; }
  .log-item.error .log-level { color: #fb7185; }
  .log-msg { word-break: break-all; color: #7a6a8a; }

  /* ===== 构建输出 / 页脚 ===== */
  .build-log { background: rgba(91,74,107,.92); color: #f0abfc; font-family: Consolas, monospace; font-size: .8rem;
    padding: 1rem; border-radius: 1rem; white-space: pre-wrap; max-height: 300px; overflow: auto; margin-top: 1rem; }
  .tip {
    background: rgba(254,249,195,.8); border: 1px solid #fde68a; color: #a16207; font-size: .85rem;
    padding: .9rem 1.1rem; border-radius: 1rem; margin-bottom: 1.5rem; line-height: 1.8;
    backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px);
  }
  footer { text-align: center; color: #b39cc4; font-size: .85rem; padding: 1.5rem 0 .5rem; line-height: 1.9; }
</style>
</head>
<body>
  <!-- 漂浮装饰 -->
  <span class="deco d1">🌸</span>
  <span class="deco d2">✨</span>
  <span class="deco d3">☁️</span>
  <span class="deco d4">🎀</span>
  <span class="deco d5">⭐</span>
  <span class="deco d6">💫</span>

<div class="container" id="app">
  <header>
    <h1>🎀 夜瑗yeizny短链管理后台（本地）</h1>
    <div class="head-right">
      <div class="db-status" :class="status.connected ? 'on' : 'off'">
        <span class="dot"></span>
        <span v-if="status.checking">检测数据库连接中…</span>
        <span v-else-if="status.connected">已连接 D1 · {{ status.count }} 条短链</span>
        <span v-else>未连接：{{ status.error || '未知原因' }}</span>
      </div>
    </div>
  </header>

  <div class="tip">
    💡 短链数据存于 Cloudflare D1，增删改<strong>即时生效</strong>，前端运行时查询，无需重新部署。
    本地面板无需登录（仅监听 127.0.0.1），线上版后台见 /admin.html。
  </div>

  <div class="card">
    <h2>所有短链</h2>
    <table>
      <thead><tr><th>路径</th><th>类型</th><th>目标 / 选项</th><th style="width:110px">操作</th></tr></thead>
      <tbody>
        <tr v-if="!links.length"><td colspan="4" class="empty">{{ loading ? '加载中…' : 'links 表为空，下方添加第一条 ✧' }}</td></tr>
        <tr v-for="l in links" :key="l.path">
          <td class="path">{{ l.path }}</td>
          <td><span class="badge" :class="l.type">{{ l.type === 'choice' ? '✨ 选择' : '🚀 跳转' }}</span></td>
          <td class="target">{{ summary(l) }}</td>
          <td>
            <button class="edit" @click="fillForm(l)">编辑</button>
            <button class="danger" @click="del(l)">删除</button>
          </td>
        </tr>
      </tbody>
    </table>
  </div>

  <div class="card">
    <h2>{{ editingPath ? '编辑短链 ' + editingPath : '新增短链' }}</h2>
    <div class="row">
      <div>
        <label>路径（如 /github）</label>
        <input type="text" v-model="form.path" placeholder="/github" />
      </div>
      <div>
        <label>类型</label>
        <select v-model="form.type">
          <option value="redirect">普通跳转</option>
          <option value="choice">选择页面</option>
        </select>
      </div>
    </div>

    <div v-if="form.type === 'redirect'">
      <label>目标 URL</label>
      <input type="text" v-model="form.target" placeholder="https://example.com" />
    </div>

    <div v-else>
      <label>页面标题</label>
      <input type="text" v-model="form.title" placeholder="选择" />
      <label>选项（标签 / 描述 / URL）</label>
      <div class="opt-row" v-for="(o, i) in form.options" :key="i">
        <input type="text" v-model="o.label" placeholder="标签" />
        <input type="text" v-model="o.description" placeholder="描述" />
        <input type="text" v-model="o.url" placeholder="https://..." />
        <button type="button" class="danger" @click="removeOption(i)">×</button>
      </div>
      <button type="button" class="secondary" @click="addOption">+ 添加选项</button>
    </div>

    <div class="actions">
      <button @click="save">保存</button>
      <button v-if="editingPath" class="secondary" @click="resetForm">取消编辑</button>
      <span class="status-msg" :class="msg.ok ? 'ok' : 'err'">{{ msg.show ? msg.text : '' }}</span>
    </div>
  </div>

  <div class="card">
    <h2>构建</h2>
    <div class="actions" style="margin-top:0">
      <button @click="runBuild" :disabled="building">{{ building ? '构建中…' : '重新构建 dist（node build.js）' }}</button>
      <span class="status-msg" :class="buildOk === null ? '' : (buildOk ? 'ok' : 'err')">
        {{ buildOk === null ? '' : (buildOk ? '✓ 构建成功' : '✗ 构建失败') }}
      </span>
    </div>
    <div class="build-log" v-if="buildLog">{{ buildLog }}</div>
  </div>

  <div class="card">
    <h2>操作日志</h2>
    <div class="actions" style="margin:0 0 .8rem">
      <button type="button" class="secondary" @click="loadLogs">刷新</button>
      <button type="button" class="secondary" @click="logs = []">清空显示</button>
      <label style="margin:0;display:flex;align-items:center;gap:.4rem;font-size:.85rem;color:#9d8bb0">
        <input type="checkbox" v-model="autoLogs" style="width:auto" /> 自动刷新（3s）
      </label>
    </div>
    <div class="log-list">
      <div v-if="!logs.length" class="empty">暂无日志</div>
      <div class="log-item" :class="e.level" v-for="(e, i) in logs" :key="i">
        <span class="log-time">{{ e.time }}</span>
        <span class="log-level">{{ e.level.toUpperCase() }}</span>
        <span class="log-msg">{{ e.msg }}</span>
      </div>
    </div>
  </div>

  <footer>
    🌸 夜瑗yeizny短链管理后台 · Vue 3 + 本地 Node 代理直连 Cloudflare D1 🌸<br />
    仅监听 127.0.0.1 · 凭据保存在 .env（已通过 .gitignore 排除提交）
  </footer>
</div>

<script>
(function () {
  var createApp = Vue.createApp, ref = Vue.ref, reactive = Vue.reactive, onMounted = Vue.onMounted;

  createApp({
    setup: function () {
      var links = ref([]);
      var loading = ref(true);
      var status = reactive({ connected: false, count: 0, error: '', checking: true });
      var logs = ref([]);
      var autoLogs = ref(true);
      var form = reactive({ path: '', type: 'redirect', target: '', title: '', options: [] });
      var editingPath = ref(null);
      var msg = reactive({ text: '', ok: false, show: false });
      var building = ref(false);
      var buildLog = ref('');
      var buildOk = ref(null);

      function api(url, opts) {
        return fetch(url, opts).then(function (r) {
          return r.json().catch(function () { return {}; }).then(function (d) {
            if (!r.ok || d.error) throw new Error(d.error || ('HTTP ' + r.status));
            return d;
          });
        });
      }

      function flash(text, ok) {
        msg.text = text; msg.ok = ok; msg.show = true;
        setTimeout(function () { if (msg.text === text) msg.show = false; }, 4000);
      }

      function parseRow(row) {
        if (row.type === 'choice') {
          var options = [];
          try { options = JSON.parse(row.target || '[]'); } catch (e) {}
          return { path: row.path, type: 'choice', title: row.title || '', options: options };
        }
        return { path: row.path, type: 'redirect', target: row.target || '' };
      }

      function summary(l) {
        if (l.type === 'choice') {
          return l.title + ' → ' + l.options.map(function (o) { return o.label; }).join('、');
        }
        return l.target;
      }

      function load() {
        return api('/api/links').then(function (d) {
          links.value = (d.links || []).map(parseRow);
          loading.value = false;
        }).catch(function (e) {
          loading.value = false;
          flash('读取 D1 失败: ' + e.message, false);
        });
      }

      function loadStatus() {
        return api('/api/status').then(function (d) {
          status.connected = !!d.connected;
          status.count = d.count || 0;
          status.error = d.error || '';
          status.checking = false;
        }).catch(function (e) {
          status.connected = false; status.error = e.message; status.checking = false;
        });
      }

      function loadLogs() {
        return api('/api/logs').then(function (d) {
          logs.value = (d.logs || []).slice().reverse();
        }).catch(function () {});
      }

      function fillForm(l) {
        editingPath.value = l.path;
        form.path = l.path;
        form.type = l.type;
        form.target = l.target || '';
        form.title = l.title || '';
        form.options = l.type === 'choice'
          ? l.options.map(function (o) { return { label: o.label, description: o.description, url: o.url }; })
          : [];
        window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
      }

      function resetForm() {
        editingPath.value = null;
        form.path = ''; form.type = 'redirect'; form.target = ''; form.title = ''; form.options = [];
      }

      function addOption() { form.options.push({ label: '', description: '', url: '' }); }
      function removeOption(i) { form.options.splice(i, 1); }

      function save() {
        var body = { path: form.path, type: form.type };
        if (form.type === 'redirect') body.target = form.target;
        else { body.title = form.title; body.options = form.options; }
        api('/api/links', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }).then(function () {
          flash((editingPath.value ? '已更新 ' : '已添加 ') + form.path, true);
          resetForm();
          load(); loadLogs(); loadStatus();
        }).catch(function (e) {
          flash('保存失败: ' + e.message, false);
        });
      }

      function del(l) {
        if (!confirm('删除 ' + l.path + ' ？')) return;
        api('/api/links?path=' + encodeURIComponent(l.path), { method: 'DELETE' }).then(function () {
          if (editingPath.value === l.path) resetForm();
          load(); loadLogs(); loadStatus();
        }).catch(function (e) { flash('删除失败: ' + e.message, false); });
      }

      function runBuild() {
        building.value = true; buildLog.value = ''; buildOk.value = null;
        api('/api/build', { method: 'POST' }).then(function (d) {
          buildLog.value = d.output || '(无输出)';
          buildOk.value = d.ok;
          loadLogs();
        }).catch(function (e) {
          buildOk.value = false;
          buildLog.value = e.message;
        }).finally(function () { building.value = false; });
      }

      onMounted(function () {
        load(); loadStatus(); loadLogs();
        setInterval(function () { if (autoLogs.value) loadLogs(); }, 3000);
        setInterval(loadStatus, 10000);
      });

      return {
        links: links, loading: loading, status: status, logs: logs, autoLogs: autoLogs,
        form: form, editingPath: editingPath, msg: msg,
        building: building, buildLog: buildLog, buildOk: buildOk,
        summary: summary, loadLogs: loadLogs,
        fillForm: fillForm, resetForm: resetForm, addOption: addOption, removeOption: removeOption,
        save: save, del: del, runBuild: runBuild,
      };
    }
  }).mount('#app');
})();
</script>
</body>
</html>`;

// ---- HTTP 服务 ----
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 1e6) { reject(new Error('body too large')); req.destroy(); }
    });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('JSON 解析失败')); }
    });
    req.on('error', reject);
  });
}

function sendJSON(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(PAGE);
    }

    // 本地托管 Vue 运行时（与 frontend/ 同源，避免 CDN 被墙）
    if (req.method === 'GET' && url.pathname === '/vue.global.prod.js') {
      const vueFile = path.join(__dirname, 'frontend', 'vue.global.prod.js');
      if (fs.existsSync(vueFile)) {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        return res.end(fs.readFileSync(vueFile));
      }
      return sendJSON(res, 404, { error: 'vue.global.prod.js 不存在，请重新下载' });
    }

    // 数据库连接状态
    if (url.pathname === '/api/status' && req.method === 'GET') {
      try {
        const rows = await d1Query('SELECT COUNT(*) AS n FROM links');
        return sendJSON(res, 200, { connected: true, count: rows[0] ? rows[0].n : 0, database_id: CF_DATABASE_ID });
      } catch (err) {
        return sendJSON(res, 200, { connected: false, error: err.message, database_id: CF_DATABASE_ID });
      }
    }

    if (url.pathname === '/api/links' && req.method === 'GET') {
      const links = await d1Query('SELECT path, type, target, title FROM links ORDER BY path');
      return sendJSON(res, 200, { links });
    }

    if (url.pathname === '/api/logs' && req.method === 'GET') {
      return sendJSON(res, 200, { logs });
    }

    if (url.pathname === '/api/links' && req.method === 'POST') {
      const link = normalizeLink(await readBody(req));
      const existing = await d1Query('SELECT 1 AS x FROM links WHERE path = ?1', [link.path]);
      await d1Query(
        'INSERT INTO links (path, type, target, title) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(path) DO UPDATE SET type=?2, target=?3, title=?4',
        [link.path, link.type, link.target, link.title]
      );
      addLog('ok', `${existing.length ? '更新' : '新增'}短链 ${link.path}（${link.type === 'choice' ? '选择页面: ' + link.title : '跳转到 ' + link.target}）`);
      return sendJSON(res, 200, { ok: true, path: link.path });
    }

    if (url.pathname === '/api/links' && req.method === 'DELETE') {
      const p = url.searchParams.get('path');
      if (!p) return sendJSON(res, 400, { error: '缺少 path 参数' });
      await d1Query('DELETE FROM links WHERE path = ?1', [p]);
      addLog('info', `删除短链 ${p}`);
      return sendJSON(res, 200, { ok: true });
    }

    if (url.pathname === '/api/build' && req.method === 'POST') {
      addLog('info', '开始构建：node build.js');
      const child = spawn(process.execPath, [path.join(__dirname, 'build.js')], { cwd: __dirname });
      let output = '';
      child.stdout.on('data', (d) => { output += d; });
      child.stderr.on('data', (d) => { output += d; });
      child.on('close', (code) => {
        addLog(code === 0 ? 'ok' : 'error', `构建结束，退出码 ${code}`);
        sendJSON(res, 200, { ok: code === 0, output });
      });
      child.on('error', (e) => {
        addLog('error', '构建进程启动失败: ' + e.message);
        sendJSON(res, 200, { ok: false, output: e.message });
      });
      return;
    }

    sendJSON(res, 404, { error: 'Not Found' });
  } catch (err) {
    addLog('error', `${req.method} ${url.pathname} 失败: ${err.message}`);
    sendJSON(res, 400, { error: err.message });
  }
});

const PORT = Number(process.env.ADMIN_PORT || 8788);
server.listen(PORT, '127.0.0.1', async () => {
  addLog('info', `管理后台启动: http://127.0.0.1:${PORT}`);
  try {
    await d1Query(`CREATE TABLE IF NOT EXISTS links (
      path   TEXT PRIMARY KEY,
      type   TEXT NOT NULL DEFAULT 'redirect',
      target TEXT,
      title  TEXT
    )`);
    addLog('ok', 'links 表已就绪');
  } catch (err) {
    addLog('warn', `建表检查失败（Token 需要 D1 编辑权限）: ${err.message}`);
  }
});
