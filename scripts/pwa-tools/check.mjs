import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const urls = process.argv.slice(2);
assert.ok(urls.length, 'Pass the localhost URL of each running app');
// An empty directory argument gives Edge a temporary regular profile. Incognito cannot install.
const context = await chromium.launchPersistentContext('', { channel: 'msedge', headless: true });
try {
  for (const url of urls) {
    const page = await context.newPage();
    const response = await page.goto(url);
    assert.ok(response.ok(), url + ' failed to load');
    assert.ok(await page.evaluate(() => isSecureContext), url + ' needs a secure context');
    const cdp = await page.context().newCDPSession(page);
    const { url: manifestUrl, errors, data } = await cdp.send('Page.getAppManifest');
    assert.deepEqual(errors, [], url + ' manifest errors');
    assert.equal(new URL(manifestUrl).origin, new URL(url).origin);
    const manifestResponse = await page.request.get(manifestUrl);
    assert.match(manifestResponse.headers()['content-type'], /^application\/manifest\+json\b/);
    const manifest = JSON.parse(data);
    assert.equal(manifest.display, 'standalone');
    assert.equal(new URL(manifest.start_url, manifestUrl).href, new URL(url).href);
    for (const size of [192, 512]) {
      const icon = manifest.icons.find(icon => icon.type === 'image/png' && icon.sizes === size + 'x' + size);
      assert.ok(icon, 'Missing ' + size + 'px PNG');
      const asset = await page.request.get(new URL(icon.src, manifestUrl).href);
      assert.ok(asset.ok());
      assert.equal(asset.headers()['content-type'], 'image/png');
      const bytes = await asset.body();
      assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      assert.equal(bytes.readUInt32BE(16), size);
      assert.equal(bytes.readUInt32BE(20), size);
    }
    const result = await cdp.send('Page.getInstallabilityErrors');
    assert.deepEqual(result.installabilityErrors, [], url + ' ' + JSON.stringify(result));
    console.log(manifest.name + ' passed on ' + url + ' (Edge ' + context.browser().version() + ')');
    await page.close();
  }
} finally {
  await context.close();
}
