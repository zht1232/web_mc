import test from 'node:test';
import assert from 'node:assert/strict';
import { scan } from './scan.mjs';
import { probes } from './probes.mjs';

test('markers only in comments, one candidate per comment', () => {
  const rows = scan('a.ts', `// TODO: placeholder\nconst a = 'FIXME'; // STUB\n`);
  assert.deepEqual(rows.map(r => r.line), [1,2]);
});
test('flags bodies, not abstract declarations, constructors or conditional returns', () => {
  const rows = scan('a.ts', `abstract class C { constructor() {} abstract f(): void;
    tick() {} ready() { return true; } ok(x: boolean) { return x; } }
    const zero = () => 0;`);
  assert.deepEqual(rows.map(r => [r.rule,r.name]), [['empty','tick'],['constant','ready'],['constant','zero']]);
});
test('does not silently skip invalid input', () => assert.throws(() => scan('a.ts','function (')));
test('probes repeat deterministically, restore clock, and retain control cases', () => {
  const clock = globalThis.performance;
  const rows = probes();
  assert.deepEqual(probes(), rows);
  assert.equal(globalThis.performance, clock);
  assert.deepEqual(rows.find(r => r.id === 'LIGHT-001').actual.slice(-2), [0,14]);
  assert.equal(rows.find(r => r.id === 'UI-001').actual.at(-1), 1000);
  assert.ok(rows.find(r => r.id === 'ANIM-001').pass);
});
