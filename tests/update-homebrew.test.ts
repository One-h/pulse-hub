import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { updateHomebrew } from '../scripts/update-homebrew.mjs';

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const arm = `${hash('arm')}  Pulse-Hub_0.1.10_aarch64.dmg`;
const intel = `${hash('intel')}  Pulse-Hub_0.1.10_x64.dmg`;
const cask = `cask "pulse-hub" do
  arch arm: "aarch64", intel: "x64"
  version "0.1.9"
  sha256 arm:   "${hash('old arm')}",
         intel: "${hash('old intel')}"
  app "Pulse Hub.app"
end
`;
const file = (text: string) => ({ sha: 'original', content: Buffer.from(text).toString('base64') });
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pulse-cask-'));
  writeFileSync(join(dir, 'Pulse-Hub_0.1.10_aarch64.dmg'), 'arm');
  writeFileSync(join(dir, 'Pulse-Hub_0.1.10_x64.dmg'), 'intel');
  writeFileSync(join(dir, 'SHA256SUMS.txt'), `${intel}\n${arm}\n`);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('updates both architectures with the original blob SHA and skips a retry', () => {
  const api = vi.fn().mockReturnValue(file(cask));
  updateHomebrew('v0.1.10', dir, api);
  const expected = cask.replace('0.1.9', '0.1.10')
    .replace(hash('old arm'), hash('arm')).replace(hash('old intel'), hash('intel'));
  expect(api).toHaveBeenLastCalledWith('repos/One-h/homebrew-tap/contents/Casks/pulse-hub.rb',
    expect.objectContaining({ branch: 'main', ...file(expected) }));
  api.mockClear().mockReturnValue(file(expected));
  updateHomebrew('v0.1.10', dir, api);
  expect(api).toHaveBeenCalledTimes(1);
});

it.each([arm, `${arm}\n${intel}\n${arm}`, `${arm}\n${intel}.sig`, `${arm}\n${intel.replace(hash('intel'), hash('arm'))}`])(
  'rejects missing, ambiguous or mismatched checksums before accessing the tap (%#)',
  (sums) => {
    const api = vi.fn();
    writeFileSync(join(dir, 'SHA256SUMS.txt'), sums);
    expect(() => updateHomebrew('v0.1.10', dir, api)).toThrow(/checksum/);
    expect(api).not.toHaveBeenCalled();
  },
);

it.each(['0.1.10', '0.2.0', 'invalid'])('never overwrites a conflicting cask at %s', (version) => {
  const api = vi.fn().mockReturnValue(file(cask.replace('0.1.9', version)));
  expect(() => updateHomebrew('v0.1.10', dir, api)).toThrow();
  expect(api).toHaveBeenCalledTimes(1);
});
