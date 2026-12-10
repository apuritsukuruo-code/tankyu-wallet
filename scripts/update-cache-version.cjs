const { createHash } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const { resolve } = require('node:path');

const root = resolve(__dirname, '..');
const versionPattern = /^const cacheName = cachePrefix \+ '[a-f0-9]+';$/m;

function versionedWorker(directory = root) {
  const path = resolve(directory, 'sw.js');
  const source = readFileSync(path, 'utf8');
  const shell = source.match(/^const shell = \[([\s\S]*?)^\]\.map\(/m);
  if (!shell || !versionPattern.test(source)) throw new Error('Could not read the Service Worker version or shell.');
  const assets = [...shell[1].matchAll(/'([^']+)'/g)].map(match => match[1]);
  if (!assets.length || new Set(assets).size !== assets.length) throw new Error('The cache asset list is empty or has duplicates.');

  const hash = createHash('sha256');
  hash.update(source.replace(versionPattern, "const cacheName = cachePrefix + '0';"));
  for (const asset of assets) {
    const content = readFileSync(resolve(directory, asset));
    hash.update(JSON.stringify([asset, createHash('sha256').update(content).digest('hex')]));
  }
  const version = hash.digest('hex').slice(0, 20);
  const updated = source.replace(versionPattern, "const cacheName = cachePrefix + '" + version + "';");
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
