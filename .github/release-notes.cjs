#!/usr/bin/env node
/**
 * Compose the GitHub Release body from the README's 更新记录 section.
 *
 * Why this exists instead of `generate_release_notes: true`:
 *
 * GitHub's auto-generated notes are a list of commit subjects. That is fine for
 * a library, but this is an end-user plugin whose releases carry breaking
 * changes ("the finished list no longer survives a restart"). Those need to be
 * the first thing a person reads, and a commit subject cannot say them.
 *
 * The README already documents every version in a 更新记录 section, so the body
 * is taken from there rather than maintained a second time. One source means the
 * Release and the README cannot disagree.
 *
 * Usage: node .github/release-notes.js <output-path>
 */
const fs = require('fs');
const path = require('path');

const OUT = process.argv[2];
if (!OUT) {
  console.error('usage: node .github/release-notes.js <output-path>');
  process.exit(2);
}

// Run from the repository root regardless of where the workflow invoked us.
const ROOT = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const version = pkg.version;

const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
const lines = readme.split('\n');

/**
 * Find `### <version>` and take everything until the next `#`/`##`/`###`
 * heading. Three levels is deliberate: a release section is `###`, and its own
 * `####` sub-headings must stay inside the body rather than end it.
 */
const heading = new RegExp(`^###\\s+v?${version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`);
const start = lines.findIndex((line) => heading.test(line));

if (start < 0) {
  // A version with no README section still gets a release, but it should say so
  // rather than publish an empty body that looks like a failure.
  const fallback = [
    `## v${version}`,
    '',
    `这个版本还没有写更新记录，见 [README](https://github.com/${repoSlug(pkg)}) 的「更新记录」。`,
    '',
  ].join('\n');
  fs.writeFileSync(OUT, fallback);
  console.log(`no 更新记录 section for v${version}; wrote a pointer`);
  process.exit(0);
}

const body = [];
for (let i = start + 1; i < lines.length; i += 1) {
  if (/^#{1,3}\s/.test(lines[i])) break;
  body.push(lines[i]);
}

const text = body.join('\n').trim();
if (!text) {
  console.error(`the 更新记录 section for v${version} is empty`);
  process.exit(1);
}

fs.writeFileSync(OUT, `## v${version}\n\n${text}\n`);
console.log(`release notes for v${version}: ${text.length} chars`);

/** `owner/repo` from package.json's repository URL, for the fallback link. */
function repoSlug(pkgJson) {
  const url = pkgJson && pkgJson.repository && pkgJson.repository.url;
  if (typeof url !== 'string') return 'AFSKL/dsh-comfy-progress';
  const m = /github\.com[/:]([^/]+)\/([^/.]+)/.exec(url);
  return m ? `${m[1]}/${m[2]}` : 'AFSKL/dsh-comfy-progress';
}
