// Opt-in U-046 test. Uses a fresh, non-persistent browser context and a test-only DB.
// Requires the local Vite server. Does not load the game or use existing user data.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { chromePath } from '../lib/browser.mjs';

const browser = await chromium.launch({ executablePath: chromePath() });
try {
  const page = await browser.newPage();
  const url = 'http://127.0.0.1:5174/audit-idb-test';
  await page.route(url, route => route.fulfill({ contentType: 'text/html', body: '<title>Audit</title>' }));
  await page.goto(url);
  const result = await page.evaluate(async () => {
    const { IndexedDbKeyValueStore } = await import('/src/client/world/save/SaveDatabase.ts');
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('audit-transaction-test', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('test');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const store = new IndexedDbKeyValueStore(db, 'test');
    await store.put('key', 'before');
    const before = await store.get('key');
    // Abort the real transaction just after the request success event, before commit.
    const abortStore = new IndexedDbKeyValueStore({ transaction(name, mode) {
      const tx = db.transaction(name, mode);
      const target = tx.objectStore(name);
      return new Proxy(tx, { get(obj, key) {
        if (key !== 'objectStore') return obj[key];
        return () => ({ put(value, id) {
          const request = target.put(value, id);
          request.addEventListener('success', () => tx.abort());
          return request;
        } });
      }, set(obj, key, value) { obj[key] = value; return true; } });
    } }, 'test');
    const reported = await abortStore.put('key', 'after').then(() => 'success', () => 'failure');
    const stored = await store.get('key');
    db.close();
    return { before, reported, stored };
  });
  console.log('U-046', result);
  assert.equal(result.before, 'before');
  assert.equal(result.stored, 'before');
  assert.equal(result.reported, 'failure', 'aborted transaction must not be reported as successful');
} finally { await browser.close(); }
