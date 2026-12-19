import { execFileSync } from 'node:child_process';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { scan } from './scan.mjs';
import { probes } from './probes.mjs';

const git = (...args) => execFileSync('git', args, {encoding:'utf8'}).trimEnd();
const paths = git('ls-files', '-z', '--', 'src').split('\0').filter(p => p.endsWith('.ts'));
if (!paths.length) throw new Error('No tracked TypeScript sources');
const candidates = paths.flatMap(path => scan(path, readFileSync(path, 'utf8')));
const counts = {};
for (const {rule} of candidates) counts[rule] = (counts[rule] ?? 0) + 1;
const results = probes();
const report = { head: git('rev-parse','HEAD'), changes: git('status','--short','--','src'),
  files: paths.length, counts, results, candidates };
mkdirSync('shots/audit', {recursive:true});
writeFileSync('shots/audit/latest.json', JSON.stringify(report, null, 2) + '\n');
console.log(`${paths.length} tracked TS files; candidates only:`, counts);
for (const {id, pass, actual, expected} of results) console.log(id, pass ? 'PASS' : 'DIFF', actual, 'target', expected);
console.log('Report: shots/audit/latest.json');
if (process.argv.includes('--strict') && results.some(r => !r.pass)) process.exitCode = 1;
