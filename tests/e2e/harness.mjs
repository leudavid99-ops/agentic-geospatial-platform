import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = Number(process.env.PORT ?? 4173);
export const URL_ = `http://localhost:${PORT}`;

/** Serves the production build. */
export async function serve() {
  const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', String(PORT), '--strictPort'], { stdio: ['ignore', 'ignore', 'inherit'] });
  for (let i = 0; !(await fetch(URL_).then((r) => r.ok, () => false)); i++) {
    if (i > 100 || server.exitCode !== null) throw new Error(`vite preview did not start on port ${PORT}. Is the port free, and is dist/ built?`);
    await new Promise((r) => setTimeout(r, 200));
  }
  return () => server.kill();
}

/** Opens a separate browser. Set CHROME to use an installed one. */
export async function open() {
  const proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' } : undefined;
  const browser = await chromium.launch({
    executablePath: process.env.CHROME, proxy,
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  const context = await browser.newContext({
    viewport: { width: 1500, height: 900 }, acceptDownloads: true, permissions: ['clipboard-read', 'clipboard-write'],
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const problems = [];
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text().slice(0, 400)));
  page.on('pageerror', (e) => problems.push(`page error: ${e.stack?.slice(0, 600) ?? e}`));
  return { page, context, problems, stop: () => browser.close() };
}

const editor = (page) => page.locator('.monaco-editor').first();

export async function setCode(page, language, code) {
  await page.getByRole('tab', { name: language === 'sql' ? 'SQL' : 'Python', exact: true }).click();
  await editor(page).click();
  await page.keyboard.press('ControlOrMeta+A');
  // Pasting keeps the indentation; typing would trigger auto-indent.
  await page.evaluate((t) => navigator.clipboard.writeText(t), code);
  await page.keyboard.press('ControlOrMeta+V');
}

/** Runs the active tab and returns what the console printed for that run. */
export async function run(page, { timeout = 150_000, shortcut = false } = {}) {
  const done = page.getByTestId('done');
  const before = await done.count();
  if (shortcut) await page.keyboard.press('ControlOrMeta+Enter');
  else await page.getByRole('button', { name: /^Run/ }).click();
  await done.nth(before).waitFor({ timeout });
  return {
    ok: (await done.nth(before).getAttribute('data-ok')) === 'true',
    text: await page.getByTestId('output').innerText(),
  };
}
export async function sample(page, title) {
  await page.getByRole('button', { name: 'Samples' }).click();
  await page.getByRole('menuitem', { name: title }).click();
}
export const layerNames = (page) => page.getByTestId('layer').locator('button[aria-expanded]').allInnerTexts();
export const clear = (page) => page.getByRole('button', { name: 'Clear console' }).click().catch(() => {});
