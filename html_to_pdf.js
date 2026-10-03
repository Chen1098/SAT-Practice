const { chromium } = require('playwright-core');
(async () => {
  const [src, out] = process.argv.slice(2);
  const b = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
  const p = await b.newPage();
  await p.goto(require('url').pathToFileURL(src).href); await p.waitForTimeout(500);
  await p.evaluate(() => document.querySelectorAll('details').forEach((d) => (d.open = true)));
  await p.pdf({
    path: out, format: 'A4', printBackground: true,
    margin: { top: '14mm', bottom: '16mm', left: '10mm', right: '10mm' },
    displayHeaderFooter: true,
    headerTemplate: '<div></div>',
    footerTemplate: '<div style="width:100%;font-size:8px;color:#888;text-align:center;font-family:sans-serif">SAT 读写错题整理 · 第 <span class="pageNumber"></span> / <span class="totalPages"></span> 页</div>',
  });
  await b.close();
})();
