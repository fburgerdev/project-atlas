'use strict';
// Opens a few sites that screen out bots and notes how they answered, to check the
// browser passes as a normal one. Run with a throwaway profile:
//   APP_BROWSER_DATA=.smoke APP_BROWSER_SITECHECK=.smoke/sitecheck.txt electron .

const fs = require('node:fs');
const path = require('node:path');

const SITES = [
  'https://www.kleinanzeigen.de/',
  'https://bot.sannysoft.com/',
  'https://abrahamjuliot.github.io/creepjs/',
];

module.exports = function sitecheck({ app, run }) {
  const out = path.resolve(process.env.APP_BROWSER_SITECHECK);
  const lines = [];
  const note = (s) => { lines.push(s); fs.writeFileSync(out, lines.join('\n')); };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  (async () => {
    try {
      await wait(1500);
      for (const url of SITES) {
        const tab = run('open', url);
        await wait(12000);
        const wc = run('contents', tab.id);
        const r = await wc.executeJavaScript(`(() => {
          const text = document.body ? document.body.innerText : '';
          const failed = [...document.querySelectorAll('td.failed, td.warn')].map((td) => td.parentElement.innerText.replace(/\\s+/g, ' ').slice(0, 90));
          return {
            title: document.title,
            blocked: /IP-Bereich|gesperrt|Access Denied|captcha|unusual traffic|verify you are human/i.test(text),
            failed,
            head: text.replace(/\\s+/g, ' ').slice(0, 160),
            ua: navigator.userAgent,
            brands: navigator.userAgentData ? navigator.userAgentData.brands.map((b) => b.brand + ' ' + b.version).join(', ') : '',
            langs: navigator.languages.join(','),
            chrome: window.chrome ? Object.keys(window.chrome).join(',') : 'none',
          };
        })()`).catch((e) => ({ error: e.message }));
        note(`${url}\n  ${JSON.stringify(r)}`);
      }
      note('done');
    } catch (e) {
      note('failed: ' + e.stack);
    }
    app.quit();
  })();
};
