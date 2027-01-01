# 🔗 夜瑗yeizny短链 - Vue + Cloudflare D1 短链服务

基于 **Cloudflare Pages + D1 + Vue 3** 的短链服务:运行时直查数据库、自动跳转,配套密码保护的在线管理后台。暗夜霓虹二次元主题,零 npm 依赖,无需单独部署 Worker(Pages Functions 随项目自动加载)。

## ✨ 特性

- **前端 Vue 3 SPA(暗夜霓虹二次元主题)**
  - 任意路径(如 `/github`、`/byhzw/xjzh`)运行时查询 D1 → 浏览器控制台输出查询结果 → **立即自动跳转**(无中间过渡页)
  - 查无显示 404 视图;`/` 同样按短链解析(在 D1 中建一条 path 为 `/` 的记录即可让首页跳转,如指向博客)
  - **Vue 运行时本地托管**(`frontend/vue.global.prod.js`),不依赖任何 CDN(jsdelivr 等在国内常被连接重置)
  - 页脚显示版本号与本次更新日志(读取 `/admin-version.json` 的 `version` / `versionLog`,改完重新部署生效)
- **管理后台 `/admin.html`(Vue 3,同款主题)**
  - 短链增删改查(普通跳转 / 选择页面两种类型)
  - **访问统计**:短链总数 / 总访问量 / 今日访问 / 被访问短链数 + 近 7 天柱状图 + TOP 10 排行,15s 自动刷新
  - 数据库连接状态徽章(绿色呼吸灯,每 15s 自动重检)
  - 操作日志(D1 持久化,保留最近 500 条,5s 自动刷新)
  - 密码登录(Cookie 会话 7 天)
- **数据改完即时生效**:短链存于 D1,前端运行时查询,增删改无需重新部署
- **本地开发三件套**
  - `python dev.py` — 模拟 Pages 行为的开发服务器(静态托管 + SPA 回退 + `/api/resolve` 查询并记统计 + **完整模拟 `/api/admin/*` 后台接口**,登录/CRUD/日志/统计与线上数据互通)
  - `node admin.js` — 零依赖本地管理面板(直连 D1,含一键构建)
  - `node build.js` — 组装 `dist/` 并做 D1 连通性预检

## 📁 目录结构

```
├── frontend/
│   ├── index.html          # 前端 SPA(查询跳转 + 选择页 + 404 + 版本/日志页脚)
│   ├── admin.html          # 管理后台 SPA(Vue 3,登录 + CRUD + 统计 + 状态 + 日志)
│   ├── vue.global.prod.js  # Vue 3.5.13 运行时(本地托管,免 CDN)
│   ├── admin-version.json  # 版本号 + 本次更新日志(version / versionLog)
│   └── _redirects          # SPA 路由回退:/* -> /index.html;/admin -> /admin.html
├── functions/              # Cloudflare Pages Functions(自动加载,无需单独部署)
│   ├── api/
│   │   ├── resolve.js      # GET /api/resolve?path=/xxx  运行时查询 D1 + 记录访问统计
│   │   └── admin/
│   │       ├── _middleware.js      # /api/admin/* 统一鉴权(admin_token Cookie)
│   │       ├── login.js            # POST 登录,下发 HttpOnly Cookie
│   │       ├── logout.js           # POST 登出
│   │       ├── links.js            # 短链增删改查 + 写操作日志
│   │       ├── status.js           # D1 连接状态 + 自愈建表
│   │       ├── stats.js            # 访问统计汇总(总数/今日/7天趋势/TOP10)
│   │       └── logs.js             # 读取操作日志
├── build.js                # 组装 frontend/ -> dist/,并直连 D1 做构建期预检
├── admin.js                # 本地管理面板(零依赖 Node,http://127.0.0.1:8788)
├── dev.py                  # 本地开发服务器(模拟 Pages,http://127.0.0.1:8787)
├── wrangler.toml           # Pages 的 D1 绑定配置(wrangler 命令行使用)
├── links.json              # 旧版静态数据(仅作本地无 D1 时的参考)
└── env.example             # .env 模板
```

## 🗄️ D1 表结构

```sql
-- 短链表(dev.py/admin.js 启动或线上后台访问 /api/admin/status 时自动建表)
CREATE TABLE IF NOT EXISTS links (
  path   TEXT PRIMARY KEY,                 -- 短链路径,如 /github、/byhzw/xjzh
  type   TEXT NOT NULL DEFAULT 'redirect', -- redirect | choice
  target TEXT,                             -- redirect: 目标URL; choice: 选项JSON数组
  title  TEXT                              -- choice: 选择页面标题
);

-- 操作日志表(线上后台自动创建)
CREATE TABLE IF NOT EXISTS admin_logs (
  id    INTEGER PRIMARY KEY AUTOINCREMENT,
  time  TEXT,
  level TEXT,
  msg   TEXT
);

-- 访问统计表(resolve 命中时自动创建并累加;日期为北京时间)
CREATE TABLE IF NOT EXISTS link_hits (
  path     TEXT PRIMARY KEY,                -- 短链路径
  hits     INTEGER NOT NULL DEFAULT 0,      -- 累计访问次数
  last_hit TEXT                             -- 最近访问时间
);
CREATE TABLE IF NOT EXISTS link_daily (
  date TEXT NOT NULL,                       -- YYYY-MM-DD(北京时间)
  path TEXT NOT NULL,
  hits INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (date, path)
);
```

`choice` 行的 `target` 示例:

```json
[{"label":"Link 1","description":"描述 1","url":"https://example.com"}]
```

## 🚀 快速开始

### 1. 准备 D1 数据库

在 Cloudflare Dashboard → D1 创建(或使用已有)数据库,记下 **数据库 ID**。

### 2. 本地配置

```bash
cp env.example .env   # build.js/admin.js/dev.py 读取的都是 .env
# 填入 CF_API_TOKEN(Account -> D1 -> Edit 权限)、CF_ACCOUNT_ID、CF_DATABASE_ID
```

### 3. 本地开发

```bash
python dev.py         # http://127.0.0.1:8787 前端+后台全模拟(/admin.html 可登录,
                      # 密码取 .env 的 ADMIN_PASSWORD,未配置时默认 "dev";操作直连同一个 D1)
node admin.js         # http://127.0.0.1:8788 另一套本地管理面板(增删改查 + 一键构建)
```

### 4. 构建

```bash
node build.js
# 输出 dist/(index.html、admin.html、vue.global.prod.js、admin-version.json、_redirects)
```

## ☁️ 部署到 Cloudflare Pages

### 方式一:GitHub 集成(推荐)

1. 推送本仓库到 GitHub
2. Cloudflare Dashboard → **Workers & Pages** → **Create** → **Pages** → 连接仓库
3. 构建配置:
   - **Build command**: `node build.js`
   - **Build output directory**: `dist`
4. 部署后进入项目 **Settings**,完成两项配置:
   - **Functions → D1 namespace bindings**:变量名填 `DB`,选择你的 D1 数据库(注意与 `.env` 中 `CF_DATABASE_ID` 指向同一个库,否则线上查不到本地添加的数据)
   - **Environment variables → Production**:`ADMIN_PASSWORD` = 管理后台密码
5. 重新触发一次部署使配置生效

### 方式二:wrangler 命令行

```bash
npx wrangler pages deploy dist --project-name quicklink
```

> `functions/` 目录会随部署自动加载;D1 绑定与 `ADMIN_PASSWORD` 仍需按方式一在项目中配置(或首次用 `npx wrangler pages project create` 配合 `wrangler.toml`)。

### 本地预览线上同款

```bash
npx wrangler pages dev dist --d1 DB=你的数据库名 --remote --set ADMIN_PASSWORD=xxx
```

## 🌐 前端行为说明

| 访问 | 行为 |
|------|------|
| `/github` 等任意路径 | 调用 `/api/resolve?path=...` 查询 D1;成功后 `console.log` 输出结果并立即 `location.replace` 跳转 |
| `/xxx`(choice 类型) | 渲染选择页面(标题 + 多选项卡片 + "回到博客"按钮直达 `https://yeizny.cn`) |
| `/xxx`(不存在) | 显示 404 视图 |
| `/` | 同普通路径,按 D1 中 path=`/` 的记录跳转;无该记录则 404 |
| `/admin.html` 或 `/admin` | 管理后台,未登录时显示密码登录框 |

**访问统计**:每次短链查询命中后,`resolve.js` 通过 `waitUntil` 异步累加 `link_hits`(总次数/最近访问)与 `link_daily`(按天),不阻塞跳转;后台"访问统计"卡片展示汇总、近 7 天趋势与 TOP 10。统计自功能上线起开始计数。

浏览器控制台输出示例:

```
[夜瑗yeizny] 路径 /github 查询 结果: {path:"/github", type:"redirect", target:"https://github.com/..."}
[夜瑗yeizny] 自动跳转 -> https://github.com/...
```

## 🎨 主题与资源引用约定

- **暗夜霓虹二次元主题**:管理后台为星空 + 漂移极光 + 飘落樱花 + 玻璃拟态卡片 + 霓虹渐变文字/按钮;前端跳转页已精简为纯色深底(`#12102e`)无动效背景(装饰元素可按需删改 CSS 中 `.aurora` / `.petal` / 星空段)
- ⚠️ **SPA 页面内所有资源必须用 `/` 开头的绝对路径**(如 `/vue.global.prod.js`、`/admin-version.json`)。改成 `./` 后访问多层短链(如 `/byhzw/xjzh`)会解析成 `/byhzw/xxx` 被回退规则返回 HTML,导致 `Vue is not defined`、JSON 解析失败等诡异问题

## 🔐 安全说明

- **为什么浏览器不直接调 D1 REST API?** Cloudflare API 不支持 CORS,浏览器跨域请求会被拦截;且把 API Token 写进前端等于泄露。因此运行时查询经 Pages Functions(`env.DB` 绑定)代理,Token 全程不出服务端。
- 管理后台鉴权:`ADMIN_PASSWORD` 环境变量 → 登录下发 sha256 校验的 HttpOnly + Secure Cookie(7 天);所有 `/api/admin/*` 读写接口均受 `_middleware.js` 保护。
- 建议叠加 **Cloudflare Access**(Zero Trust → Applications)保护 `/admin.html` 与 `/api/admin/*`,获得更强的身份验证。
- `.env` 已在 `.gitignore` 中排除,**切勿把 `CF_API_TOKEN` 提交到仓库**;若曾泄露,请立即到 Dashboard 吊销重发。

## ⚠️ 常见问题

- **页面空白、控制台 `Vue is not defined`**:检查 `/vue.global.prod.js` 是否 404,以及 HTML 里是否误用了相对路径。
- **页面显示"短链不存在"但数据明明有**:确认 Pages 绑定的 D1 与 `.env`/`dev.py` 使用的是同一个数据库;在后台看"已连接 D1 · N 条"是否与预期一致。
- **删除/保存报 500**:看 F12 Network 中响应体的具体错误;多为绑定库缺表(访问一次后台状态接口会自动建表)或 Token 权限不足。
- **后台登录报"未配置 ADMIN_PASSWORD"**:在 Pages 环境变量中添加后重新部署。
- **升级版本号/更新日志**:改 `frontend/admin-version.json` 的 `version` 与 `versionLog` 字段,重新部署生效;页脚显示 Null/Error 多半是线上还是旧构建(检查 `curl https://你的域名/admin-version.json`)。
- **本地 dev.py 后台登录失败**:确认密码为 `.env` 的 `ADMIN_PASSWORD`,未配置时默认 `dev`。

## 📄 License

Apache License 2.0
