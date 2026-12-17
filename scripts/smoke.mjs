// 无头 Edge 冒烟（S7）：主流程 + 异常路径。需先启动 npm run preview -- --port 4173
// 运行：node scripts/smoke.mjs
import { chromium } from 'playwright-core';

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const URL = process.env.SMOKE_URL ?? 'http://localhost:4173/';

function assert(cond, msg) {
  if (!cond) throw new Error(`断言失败：${msg}`);
}

const browser = await chromium.launch({ executablePath: EDGE, headless: true });
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(`console: ${m.text()}`);
});

try {
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  // 主流程：首屏渲染出「记一笔」
  await page.getByRole('button', { name: '记一笔' }).waitFor({ timeout: 15000 });

  const body0 = await page.textContent('body');
  assert(body0.includes('今日清单'), '首屏应含「今日清单」');
  assert(body0.includes('未开启同步'), '异常路径：无 token 时状态条应显示「未开启同步」');
  assert(body0.includes('先添加到主屏幕') || body0.includes('添加到主屏幕'), '首屏应显示加主屏引导条');

  // 记一笔：金额 + 分类 + 保存
  await page.getByRole('button', { name: '记一笔' }).click();
  await page.getByPlaceholder('0.00').fill('12.5');
  await page.getByRole('button', { name: '吃饭', exact: true }).click();
  await page.getByPlaceholder('例如：午饭').fill('午饭');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.getByText('已记一笔').first().waitFor({ timeout: 5000 });
  await page.getByRole('button', { name: '记一笔' }).waitFor();
  const body1 = await page.textContent('body');
  assert(body1.includes('¥12.50'), '今日支出合计应为 ¥12.50');

  // 异常路径：金额非法提示
  await page.getByRole('button', { name: '记一笔' }).click();
  await page.getByPlaceholder('0.00').fill('abc');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.getByText('金额格式不对').waitFor({ timeout: 3000 });
  await page.getByRole('button', { name: '关闭' }).click();

  // 明细
  await page.getByRole('button', { name: '明细' }).click();
  await page.getByText('午饭').first().waitFor({ timeout: 5000 });
  const body2 = await page.textContent('body');
  assert(body2.includes('吃饭') && body2.includes('¥12.50'), '明细应显示分类与金额');

  // 统计
  await page.getByRole('button', { name: '统计' }).click();
  await page.getByText('本月分类占比').waitFor({ timeout: 5000 });
  const body3 = await page.textContent('body');
  assert(body3.includes('100.0%'), '本月分类占比应为 100.0%');

  // 设置：加固定任务模板 → 回今日应自动生成
  await page.getByRole('button', { name: '设置' }).click();
  await page.getByPlaceholder('新增固定任务（1–40 字）').fill('高数');
  await page.getByRole('button', { name: '添加', exact: true }).first().click();
  await page.getByText('高数').first().waitFor({ timeout: 5000 });
  const body4 = await page.textContent('body');
  assert(body4.includes('同步使用 secret gist'), '同步区应有隐私文案');
  assert(body4.includes('已开启同步，为防旧设备记录复活，暂不支持清理墓碑') === false, '未配置同步时不应显示禁用提示');

  await page.getByRole('button', { name: '今日' }).click();
  await page.getByText('高数').first().waitFor({ timeout: 5000 });
  const body5 = await page.textContent('body');
  assert(body5.includes('已完成 0 / 1'), '新增模板后今日应生成 1 条任务，进度 0 / 1');

  // 勾选打卡 → 进度 1 / 1
  await page.getByRole('button', { name: '标记完成' }).first().click();
  await page.getByText('已完成 1 / 1').waitFor({ timeout: 5000 });

  console.log(JSON.stringify({ ok: true, errors }, null, 2));
  if (errors.length > 0) process.exitCode = 2;
} catch (e) {
  console.error('SMOKE_FAILED:', e instanceof Error ? e.message : String(e));
  console.error('errors:', JSON.stringify(errors));
  await page.screenshot({ path: '.smoke-fail.png', fullPage: true }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
}
