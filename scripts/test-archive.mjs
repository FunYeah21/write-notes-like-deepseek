// Regression tests for archive-agent-note.ts / verify-archived-agent-notes.ts.
// Offline: runs the skill scripts directly with the local tsx (npx), no install step.
// Run: npm run test-archive
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const scripts = join(repo, 'skills/write-notes-like-deepseek/scripts');
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'notes-archive-test-')));
const env = { ...process.env };
delete env.AGENT_NOTE_ROOT;
delete env.AGENT_NOTE_ARCHIVE_BASE_REF;

function tsx(cwd, script, args = [], success = true) {
  const argv = ['--yes', 'tsx', join(scripts, script), ...args];
  // Windows needs a shell to launch npx.cmd; pass one quoted command string
  // (args array + shell:true is deprecated, DEP0190).
  const r = process.platform === 'win32'
    ? spawnSync(['npx', ...argv.map((a) => `"${a}"`)].join(' '), { cwd, env, encoding: 'utf8', shell: true })
    : spawnSync('npx', argv, { cwd, env, encoding: 'utf8' });
  if (r.error) throw r.error;
  assert.equal(r.status === 0, success, `${script} ${args.join(' ')}\n${r.stdout}\n${r.stderr}`);
  return r.stdout + r.stderr;
}

function note(status, eol) {
  return ['# Agent Note: 测试', '', status, '', '## Problem', '', 'x', '', '## Decision', '', 'y', '',
    '## Alternatives considered', '', '无', '', '## Consequences', '', 'z', ''].join(eol);
}

function host(name) {
  const h = join(scratch, name);
  mkdirSync(join(h, '.agents/notes/implemented/process'), { recursive: true });
  return h;
}

const seal = (text) => `sha256:${createHash('sha256').update(text.replace(/\r\n?/g, '\n')).digest('hex')}`;

try {
  // 1. CRLF note archives, keeps CRLF, and seal is line-ending agnostic
  {
    const h = host('crlf');
    const rel = '.agents/notes/implemented/process/2026-12-01-crlf.md';
    writeFileSync(join(h, rel), note('Status: implemented', '\r\n'));
    tsx(h, 'archive-agent-note.ts', [rel]);
    const archived = join(h, '.agents/notes/archived/process/2026-12-01-crlf.md');
    const text = readFileSync(archived, 'utf8');
    assert.ok(text.includes('\r\n'), 'archived note keeps CRLF');
    assert.ok(!/[^\r]\n/.test(text), 'no mixed line endings');
    assert.match(text.split('\r\n')[3], /^Archived: \d{4}-\d{2}-\d{2}$/);
    tsx(h, 'verify-archived-agent-notes.ts');

    // Simulate the same file checked out with LF on Linux CI: seal must still match
    writeFileSync(archived, text.replace(/\r\n/g, '\n'));
    tsx(h, 'verify-archived-agent-notes.ts');

    // Tampering is still caught
    writeFileSync(archived, text + 'tampered\r\n');
    assert.match(tsx(h, 'verify-archived-agent-notes.ts', [], false), /seal mismatch/);
  }

  // 2. LF seals equal raw-byte SHA-256 (backward compatible with existing manifests)
  {
    const h = host('lf');
    const rel = '.agents/notes/implemented/process/2026-12-02-lf.md';
    writeFileSync(join(h, rel), note('Status: implemented', '\n'));
    tsx(h, 'archive-agent-note.ts', [rel]);
    const archived = readFileSync(join(h, '.agents/notes/archived/process/2026-12-02-lf.md'));
    const manifest = JSON.parse(readFileSync(join(h, '.agents/notes/archived/manifest.json'), 'utf8'));
    const rawHash = `sha256:${createHash('sha256').update(archived).digest('hex')}`;
    assert.equal(manifest.files['archived/process/2026-12-02-lf.md'], rawHash);
    assert.equal(rawHash, seal(archived.toString('utf8')));
  }

  // 3. Chinese status line passes format check, archives, and verifies
  {
    const h = host('zh');
    const rel = '.agents/notes/implemented/process/2026-12-03-zh.md';
    writeFileSync(join(h, rel), note('状态：已实现', '\n'));
    tsx(h, 'verify-agent-note-format.ts');
    tsx(h, 'archive-agent-note.ts', [rel]);
    tsx(h, 'verify-archived-agent-notes.ts');
  }

  // 4. Corrupt manifest: refuse, leave note in place, keep manifest bytes
  {
    const h = host('badmanifest');
    const rel = '.agents/notes/implemented/process/2026-12-04-bad.md';
    writeFileSync(join(h, rel), note('Status: implemented', '\n'));
    mkdirSync(join(h, '.agents/notes/archived'), { recursive: true });
    const manifestPath = join(h, '.agents/notes/archived/manifest.json');
    writeFileSync(manifestPath, '{ not json');
    assert.match(tsx(h, 'archive-agent-note.ts', [rel], false), /manifest\.json is invalid/);
    assert.ok(existsSync(join(h, rel)), 'note not moved');
    assert.ok(!existsSync(join(h, '.agents/notes/archived/process/2026-12-04-bad.md')));
    assert.equal(readFileSync(manifestPath, 'utf8'), '{ not json');
    assert.equal(readFileSync(join(h, rel), 'utf8'), note('Status: implemented', '\n'), 'note content untouched');
  }

  console.log('ok: archive regression tests passed');
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
