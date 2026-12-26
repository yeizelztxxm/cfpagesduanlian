// 构建脚本：把 Vue 前端（frontend/）组装到 dist/，并直连 Cloudflare D1 做连通性预检
// 运行时短链查询由 Pages Functions（functions/api/resolve.js）完成，无需单独 Worker
const fs = require('fs');
const path = require('path');

// ---- 加载 .env（不覆盖已有环境变量，便于 CI/Pages 用真实 env）----
const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf-8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env)) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
}

const srcDir = path.join(__dirname, 'frontend');
const outputDir = path.join(__dirname, 'dist');

// ---- 构建期 D1 预检（REST API 直连，验证 links 表可用）----
async function checkD1() {
  const { CF_API_TOKEN, CF_ACCOUNT_ID, CF_DATABASE_ID } = process.env;
  if (!CF_API_TOKEN || !CF_ACCOUNT_ID || !CF_DATABASE_ID) {
    console.warn('! 未配置 CF_API_TOKEN / CF_ACCOUNT_ID / CF_DATABASE_ID，跳过 D1 预检');
    return;
  }
  try {
    const resp = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/d1/database/${CF_DATABASE_ID}/query`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${CF_API_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ sql: 'SELECT COUNT(*) AS n FROM links' }),
      }
    );
    const payload = await resp.json();
    if (!resp.ok || payload.success !== true) {
      const errs = (payload.errors || []).map((e) => e.message).join('; ');
      throw new Error(errs || `HTTP ${resp.status}`);
    }
    const n = payload.result?.[0]?.results?.[0]?.n ?? 0;
    console.log(`✓ D1 预检通过：links 表共 ${n} 条短链`);
  } catch (err) {
    console.warn(`! D1 预检失败（不影响部署，运行时由 Pages Functions 查询）: ${err.message}`);
  }
}

async function main() {
  if (!fs.existsSync(srcDir)) {
    console.error('缺少 frontend/ 目录');
    process.exit(1);
  }

  // 清理旧产物（Windows 下 dist 目录本身可能被占用，只清空内容不删目录）
  fs.mkdirSync(outputDir, { recursive: true });
  for (const entry of fs.readdirSync(outputDir)) {
    try {
      fs.rmSync(path.join(outputDir, entry), { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    } catch (err) {
      console.warn(`! 无法清理 dist/${entry}（${err.code}），将被本次构建覆盖`);
    }
  }

  // 复制 Vue 前端
  for (const file of fs.readdirSync(srcDir)) {
    fs.copyFileSync(path.join(srcDir, file), path.join(outputDir, file));
    console.log(`✓ 生成: dist/${file}`);
  }

  await checkD1();

  console.log('\n完成！');
  console.log('部署提示：');
  console.log('  1. Pages 构建设置：Build command = node build.js，输出目录 = dist');
  console.log('  2. functions/ 目录会被 Pages 自动加载（无需单独部署 Worker）');
  console.log('  3. 需在 Pages 项目绑定 D1（变量名 DB），见 wrangler.toml');
  console.log('  4. 需配置环境变量 ADMIN_PASSWORD（管理后台密码），后台入口为 /admin.html');
}

main().catch((err) => {
  console.error('构建失败:', err);
  process.exit(1);
});
