# 🔗 夜瑗yeizny短链 - Vue + Cloudflare D1 短链服务

基于 **Cloudflare Pages + D1 + Vue 3** 的短链服务:运行时直查数据库、自动跳转,配套密码保护的在线管理后台。无需单独部署 Worker(Pages Functions 随项目自动加载),也无需任何构建依赖(零 npm 包)。

## ✨ 特性

- **前端 Vue 3 SPA**
  - 无参数访问 `/`:主页面,展示 D1 中全部短链
  - 带参数访问如 `/github`:运行时查询 D1 → 浏览器控制台输出查询结果 → 自动跳转
  - `choice` 类型渲染多选项页面;查无显示 404 视图
- **管理后台 `/admin.html`(Vue 3)**
  - 短链增删改查(普通跳转 / 选择页面两种类型)
  - 数据库连接状态徽章(每 15s 自动重检)
  - 操作日志(D1 持久化,保留最近 500 条)
  - 密码登录(Cookie 会话 7 天)
- **数据改完即时生效**:短链存于 D1,前端运行时查询,增删改无需重新部署
- **本地管理面板 `admin.js`**:零依赖 Node 服务,同样直连 D1,可离线使用

## 📁 目录结构

```
├── frontend/
│   ├── index.html        # 前端 SPA(主页面 + 查询跳转 + 选择页 + 404)
│   ├── admin.html        # 管理后台 SPA(Vue 3)
│   └── _redirects        # SPA 路由回退:/* -> /index.html
├── functions/            # Cloudflare Pages Functions(自动加载,无需单独部署)
│   ├── api/
│   │   ├── resolve.js    # GET /api/resolve?path=/xxx  运行时查询 D1
│   │   └── admin/
│   │       ├── _middleware.js  # /api/admin/* 统一鉴权(admin_token Cookie)
│   │       ├── login.js        # POST 登录,下发 HttpOnly Cookie
│   │       ├── logout.js       # POST 登出
│   │       ├── links.js        # 短链增删改查 + 写操作日志
│   │       ├── status.js       # D1 连接状态 + 短链数量
│   │       └── logs.js         # 读取操作日志
├── build.js              # 组装 frontend/ -> dist/,并直连 D1 做构建期预检
├── admin.js              # 本地管理面板(零依赖 Node,http://127.0.0.1:8788)
├── wrangler.toml         # Pages 的 D1 绑定配置(wrangler 命令行使用)
├── links.json            # 旧版静态数据(仅作本地无 D1 时的参考)
└── env.example           # .env 模板
```

## 🗄️ D1 表结构

```sql
-- 短链表(本地 admin.js 启动时会自动建表)
CREATE TABLE IF NOT EXISTS links (
  path   TEXT PRIMARY KEY,                 -- 短链路径,如 /github
  type   TEXT NOT NULL DEFAULT 'redirect', -- redirect | choice
  target TEXT,                             -- redirect: 目标URL; choice: 选项JSON数组
  title  TEXT                              -- choice: 选择页面标题
);

-- 操作日志表(线上后台首次访问 /api/admin/status 时自动建表)
CREATE TABLE IF NOT EXISTS admin_logs (
  id    INTEGER PRIMARY KEY AUTOINCREMENT,
  time  TEXT,
  level TEXT,
  msg   TEXT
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
cp env.example .env   # 建议重命名为 .env,build.js/admin.js 读取的是 .env
# 填入 CF_API_TOKEN(Account -> D1 -> Edit 权限)、CF_ACCOUNT_ID、CF_DATABASE_ID
```

### 3. 本地使用管理面板

```bash
node admin.js
# 打开 http://127.0.0.1:8788,增删改短链、查看日志、一键构建
```

### 4. 本地构建

```bash
node build.js
# 输出 dist/(index.html、admin.html、_redirects),并做 D1 连通性预检
```

## ☁️ 部署到 Cloudflare Pages

### 方式一:GitHub 集成(推荐)

1. 推送本仓库到 GitHub
2. Cloudflare Dashboard → **Workers & Pages** → **Create** → **Pages** → 连接仓库
3. 构建配置:
   - **Build command**: `node build.js`
   - **Build output directory**: `dist`
4. 部署后进入项目 **Settings**,完成两项配置:
   - **Functions → D1 namespace bindings**:变量名填 `DB`,选择你的 D1 数据库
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
| `/` | 主页面:调用 `/api/resolve`(无 path)拉取全部短链并列表展示 |
| `/github` 等 | 调用 `/api/resolve?path=/github` 查询 D1;成功后 `console.log` 输出结果并 `location.replace` 自动跳转 |
| `/xxx`(choice 类型) | 渲染选择页面(标题 + 多选项卡片) |
| `/xxx`(不存在) | 显示 404 视图 |
| `/admin.html` | 管理后台,未登录时显示密码登录框 |

浏览器控制台输出示例:

```
[夜瑗yeizny] 路径 /github 查询 D1 结果: {path:"/github", type:"redirect", target:"https://github.com/..."}
[夜瑗yeizny] 自动跳转 -> https://github.com/...
```

## 🔐 安全说明

- **为什么浏览器不直接调 D1 REST API?** Cloudflare API 不支持 CORS,浏览器跨域请求会被拦截;且把 API Token 写进前端等于泄露。因此运行时查询经 Pages Functions(`env.DB` 绑定)代理,Token 全程不出服务端。
- 管理后台鉴权:`ADMIN_PASSWORD` 环境变量 → 登录下发 sha256 校验的 HttpOnly + Secure Cookie(7 天);所有 `/api/admin/*` 写读接口均受 `_middleware.js` 保护。
- 建议叠加 **Cloudflare Access**(Zero Trust → Applications)保护 `/admin.html` 与 `/api/admin/*`,获得更强的身份验证。
- `.env` 已在 `.gitignore` 中排除,**切勿把 `CF_API_TOKEN` 提交到仓库**。

## ⚠️ 常见问题

- **页面显示"无法连接 D1"**:检查 Pages 项目是否绑定了 D1 且变量名为 `DB`。
- **后台登录报"未配置 ADMIN_PASSWORD"**:在 Pages 环境变量中添加后重新部署。
- **旧域名 404**:本版本为 SPA 路由(`_redirects` 回退),确认 Pages 输出目录为 `dist` 且其中包含 `_redirects`。