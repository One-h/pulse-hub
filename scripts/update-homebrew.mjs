import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const path = 'repos/One-h/homebrew-tap/contents/Casks/pulse-hub.rb';

function ghApi(endpoint, body) {
  const args = body ? ['--method', 'PUT', '--input', '-'] : [];
  return JSON.parse(execFileSync('gh', ['api', endpoint, ...args], {
    encoding: 'utf8',
    input: JSON.stringify(body),
  }));
}

export function updateHomebrew(tag, dir, api = ghApi) {
  if (!/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag)) {
    throw new Error('Expected a stable vX.Y.Z tag');
  }
  const version = tag.slice(1);
  const lines = readFileSync(join(dir, 'SHA256SUMS.txt'), 'utf8').split(/\r?\n/);
  function verifiedDigest(arch) {
    const name = `Pulse-Hub_${version}_${arch}.dmg`;
    const entries = lines.filter((line) => line.trim().split(/\s+\*?/).at(-1) === name);
    const digest = createHash('sha256').update(readFileSync(join(dir, name))).digest('hex');
    if (entries.length !== 1 || entries[0] !== `${digest}  ${name}`) {
      throw new Error(`Missing, duplicate or invalid checksum for ${name}`);
    }
    return digest;
  }

  const arm = verifiedDigest('aarch64');
  const intel = verifiedDigest('x64');
  const file = api(`${path}?ref=main`);
  const cask = Buffer.from(file.content, 'base64').toString('utf8');

  // Treat the tap as text. Refuse ambiguous edits and stale release jobs.
  const versions = [...cask.matchAll(/^ +version "(\d+\.\d+\.\d+)"$/gm)];
  const hashes = [...cask.matchAll(/^ +sha256 arm: +"([a-f0-9]{64})",\s+intel: +"([a-f0-9]{64})"$/gm)];
  if (!file.sha || versions.length !== 1 || hashes.length !== 1 ||
      !/^ +arch arm: "aarch64", intel: "x64"$/m.test(cask)) {
    throw new Error('Unexpected pulse-hub cask format');
  }
  const order = version.localeCompare(versions[0][1], 'en', { numeric: true });
  if (order < 0) throw new Error('Refusing to downgrade the cask');
  if (order === 0) {
    if (arm !== hashes[0][1] || intel !== hashes[0][2]) {
      throw new Error('Checksums changed for an existing release');
    }
    return 'Cask already up to date';
  }

  const updated = cask
    .replace(versions[0][0], `  version "${version}"`)
    .replace(hashes[0][0], `  sha256 arm:   "${arm}",\n         intel: "${intel}"`);
  api(path, {
    branch: 'main',
    sha: file.sha,
    message: `Update pulse-hub to ${version}`,
    content: Buffer.from(updated).toString('base64'),
  });
  return `Updated pulse-hub to ${version}`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(updateHomebrew(process.argv[2], process.argv[3]));
}
