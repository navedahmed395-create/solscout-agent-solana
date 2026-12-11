// Headless browser check (desktop 1280x720 + mobile 390x844): runs all missions, screenshots, overflow + console errors.
import { chromium } from 'playwright';
const URL = process.argv[2] || 'http://localhost:8095/';
const shots = process.argv[3] || 'docs';
const b = await chromium.launch({ channel: 'chrome', headless: true });
const W = (p, s, t = 180000) => p.waitForSelector(s, { timeout: t });
const report = [];
for (const [name, vp] of [['desktop', { width: 1280, height: 720 }], ['mobile', { width: 390, height: 844 }]]) {
  const c = await b.newContext({ viewport: vp, deviceScaleFactor: name === 'mobile' ? 2 : 1 }); const p = await c.newPage();
  const errs = []; p.on('console', (m) => m.type() === 'error' && errs.push(m.text())); p.on('pageerror', (e) => errs.push(e.message));
  const ov = async (tag) => { const o = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth); report.push(name + ' ' + tag + ' overflow=' + o); };
  await p.goto(URL + '#/hunt'); await p.click('#huntRun'); await W(p, '#o-hunt .verdict, #o-hunt .err'); await ov('hunt');
  if (name === 'desktop') { console.log('HUNT', (await p.textContent('#o-hunt')).slice(0,600)); if (await p.$('#o-hunt .fig')) await p.click('#o-hunt .fig >> nth=1'); await p.waitForTimeout(900); await p.screenshot({ path: shots + '/screenshot-1-anomaly-hunter.png' }); await p.evaluate(() => scrollTo(0, 0)); await p.screenshot({ path: shots + '/screenshot-1b-hunt-top.png' }); }
  else await p.screenshot({ path: shots + '/screenshot-mobile-hunt.png' });
  await p.goto(URL + '#/dd/BONK'); await W(p, '#o-dd .verdict, #o-dd .err'); await ov('dd');
  await p.evaluate(() => document.querySelector('#o-dd .verdict').scrollIntoView()); await p.waitForTimeout(400);
  await p.screenshot({ path: shots + '/screenshot-' + (name === 'desktop' ? '2-due-diligence' : 'mobile-dd') + '.png' });
  await p.goto(URL + '#/guard'); await p.click('#guardRun'); await W(p, '#o-guard .verdict, #o-guard .err'); await ov('guard');
  await p.evaluate(() => document.querySelector('#o-guard .verdict')?.scrollIntoView()); await p.waitForTimeout(400);
  await p.screenshot({ path: shots + '/screenshot-' + (name === 'desktop' ? '3-guardrail-policy' : 'mobile-guard') + '.png' });
  await p.goto(URL + '#/mcp'); await p.waitForTimeout(500); await ov('mcp');
  if (name === 'desktop') await p.screenshot({ path: shots + '/screenshot-4-mcp-tools.png' });
  const texts = await p.evaluate(() => [...document.querySelectorAll('.err')].map((e) => e.textContent));
  report.push(name + ' errors=' + JSON.stringify(errs.slice(0, 5)) + ' uiErr=' + JSON.stringify(texts));
  await c.close();
}
console.log(report.join('\n')); await b.close();
