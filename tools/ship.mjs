// Ship an update to everyone: node tools/ship.mjs "Title" "note 1" "note 2" …
// Bumps the version, adds the patch notes, rebuilds the update manifest, commits and pushes to main.
// The app updates itself from main and Discord posts the notes, so the notes are public.
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const [title, ...notes] = process.argv.slice(2);
if (!title || !notes.length) { console.error('usage: node tools/ship.mjs "Title" "note 1" "note 2" …'); process.exit(1); }
const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();
if (git('rev-parse', '--abbrev-ref', 'HEAD') !== 'main') { console.error('Ship from main.'); process.exit(1); }
git('fetch', '-q', 'origin');
if (git('log', '--oneline', 'HEAD..origin/main')) { console.error('origin/main has newer commits: commit or stash, then git pull --rebase, and run this again.'); process.exit(1); }
const json = (f, fn) => { const o = JSON.parse(readFileSync(f, 'utf8')); fn(o); writeFileSync(f, JSON.stringify(o, null, 2) + '\n'); };
let version;
json('package.json', (p) => { version = p.version = p.version.replace(/\d+$/, (n) => +n + 1); });
json('public/patch-notes.json', (n) => n.unshift({ version, title, notes }));
execFileSync(process.execPath, ['tools/make-manifest.js'], { stdio: 'ignore' });
git('add', '-A');
git('commit', '-qm', title);
git('push', '-q', 'origin', 'main');
console.log(`Shipped ${version}: ${title}`);
