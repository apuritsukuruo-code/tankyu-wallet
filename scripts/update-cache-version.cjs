const { createHash } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const { resolve } = require('node:path');

const root = resolve(__dirname, '..');
const versionPattern = /^const cacheName = cachePrefix \+ '[a-f0-9]+';$/m;
const hashesPattern = /^const shellHashes = \{.*\};$/m;

function validateReleaseVersion(directory, assets) {
  if (!assets.includes('releases.json')) return;
  const history = JSON.parse(readFileSync(resolve(directory, 'releases.json'), 'utf8'));
  const html = readFileSync(resolve(directory, 'index.html'), 'utf8');
  const version = html.match(/^const APP_VERSION = '(\d+\.\d+\.\d+)';$/m)?.[1];
  const cmp = new Intl.Collator('en', { numeric: true }).compare;
  if (!Array.isArray(history) || history[0]?.version !== version || !version ||
      history.some((release, index) => !/^\d+\.\d+\.\d+$/.test(release.version) ||
        (index > 0 && cmp(history[index - 1].version, release.version) <= 0) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(release.date) ||
        !['features', 'improvements', 'fixes'].every(key => Array.isArray(release[key]) &&
          release[key].every(text => typeof text === 'string' && text.trim())))) {
    throw new Error('releases.json must be newest first and match APP_VERSION.');
  }
}

function versionedWorker(directory = root) {
  const path = resolve(directory, 'sw.js');
  const source = readFileSync(path, 'utf8');
  const shell = source.match(/^const shell = \[([\s\S]*?)^\]\.map\(/m);
  if (!shell || !versionPattern.test(source)) throw new Error('Could not read the Service Worker version or shell.');
  const assets = [...shell[1].matchAll(/'([^']+)'/g)].map(match => match[1]);
  if (!assets.length || new Set(assets).size !== assets.length) throw new Error('The cache asset list is empty or has duplicates.');
  validateReleaseVersion(directory, assets);

  const shellHashes = Object.fromEntries(assets.map(asset =>
    [asset, createHash('sha256').update(readFileSync(resolve(directory, asset))).digest('hex')]));
  const template = source.replace(versionPattern, "const cacheName = cachePrefix + '0';")
    .replace(hashesPattern, 'const shellHashes = {};');
  const version = createHash('sha256').update(template).update(JSON.stringify(shellHashes)).digest('hex').slice(0, 20);
  const updated = source.replace(versionPattern, "const cacheName = cachePrefix + '" + version + "';")
    .replace(hashesPattern, 'const shellHashes = ' + JSON.stringify(shellHashes) + ';');
  return { path, source, updated, version };
}

if (require.main === module) {
  const { path, source, updated, version } = versionedWorker();
  if (process.argv.includes('--check')) {
    if (updated !== source) {
      console.error('Service Worker cache version is outdated. Run node scripts/update-cache-version.cjs.');
      process.exitCode = 1;
    }
  } else if (updated !== source) {
    writeFileSync(path, updated);
    console.log('Updated the Service Worker cache version to ' + version);
  }
}

module.exports = { versionedWorker };
