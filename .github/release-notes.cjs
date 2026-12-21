#!/usr/bin/env node
/**
 * Compose the GitHub Release body from the README's 更新记录 section, or from
 * a per-version notes file for small patch releases.
 *
 * Why this exists instead of `generate_release_notes: true`:
 *
 * GitHub's auto-generated notes are a list of commit subjects. That is fine for
 * a library, but this is an end-user plugin whose releases carry breaking
 * changes ("the finished list no longer survives a restart"). Those need to be
 * the first thing a person reads, and a commit subject cannot say them.
 *
 * Main source: the README's 更新记录 section, where the larger releases are
 * documented. One source means the Release and the README cannot disagree.
 *
 * Small patch releases are allowed to skip the README changelog — they do not
 * need a heading in the README that grows with every tiny fix. For those, a
 * `.github/release-notes/<version>.md` file supplies the body instead. It is
 * still part of the repo and therefore versioned with the tag, and it lives
 * outside `package.json#files`, so it never ships in the npm archive.
 *
 * Usage: node .github/release-notes.cjs <output-path>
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

/**
 * A small release can carry its own notes file instead of a README section.
 * Checked first so a patch release does not need to touch the README changelog.
 */
const notesFile = path.join(ROOT, '.github', 'release-notes', `${version}.md`);
if (fs.existsSync(notesFile)) {
  const note = fs.readFileSync(notesFile, 'utf8').trim();
  if (!note) {
    console.error(`.github/release-notes/${version}.md is empty`);
    process.exit(1);
  }
  // The file may already start with its own heading; do not double it.
  const body = /^#{1,2}\s/.test(note) ? note : `## v${version}\n\n${note}`;
  fs.writeFileSync(OUT, body + '\n');
  console.log(`release notes for v${version} from .github/release-notes/${version}.md: ${body.length} chars`);
  process.exit(0);
}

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
