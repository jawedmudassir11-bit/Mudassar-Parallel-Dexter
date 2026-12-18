#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const version = pkg.version || '1.0.0';

function hashFile(filePath, alg) {
  const h = crypto.createHash(alg);
  h.update(fs.readFileSync(filePath));
  return h.digest(alg === 'sha512' ? 'base64' : 'hex');
}

if (!fs.existsSync(distDir)) {
  throw new Error(`dist directory not found at ${distDir}`);
}

const candidateNames = [
  'HyperDesk-x64-mac.zip',
  'HyperDesk-arm64-mac.zip',
  'HyperDesk-x64.dmg',
  'HyperDesk-arm64.dmg'
];

const entries = [];
const sha256Lines = [];

for (const name of candidateNames) {
  const fullPath = path.join(distDir, name);
  if (!fs.existsSync(fullPath)) continue;
  const stat = fs.statSync(fullPath);
  const sha512 = hashFile(fullPath, 'sha512');
  const sha256 = hashFile(fullPath, 'sha256');
  entries.push({ url: name, sha512, size: stat.size });
  sha256Lines.push(`${sha256}  ${name}`);
}

if (entries.length === 0) {
  throw new Error('No built HyperDesk .zip or .dmg artifacts found in dist/.');
}

const primary = entries.find((e) => e.url.endsWith('.zip')) || entries[0];
const releaseDate = new Date().toISOString();

const ymlLines = [
  `version: ${version}`,
  'files:',
  ...entries.flatMap((e) => [`  - url: ${e.url}`, `    sha512: ${e.sha512}`, `    size: ${e.size}`]),
  `path: ${primary.url}`,
  `sha512: ${primary.sha512}`,
  `releaseDate: '${releaseDate}'`,
  ''
];

fs.writeFileSync(path.join(distDir, 'latest-mac.yml'), ymlLines.join('\n'), 'utf8');
fs.writeFileSync(path.join(distDir, 'SHA256SUMS.txt'), `${sha256Lines.join('\n')}\n`, 'utf8');
console.log(`Generated dist/latest-mac.yml and dist/SHA256SUMS.txt for v${version} (${entries.length} artifacts).`);
