const { execFileSync } = require('node:child_process');
const { build } = require('../package.json');

function releaseRepository() {
  const configured = process.env.GITHUB_REPOSITORY || process.env.BRAIN_BLAST_GITHUB_REPOSITORY;
  if (configured) return configured;
  try {
    const origin = execFileSync('git', ['remote', 'get-url', 'origin'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    const ssh = origin.match(/^git@github\.com:([^/]+\/[^/]+)$/i);
    if (ssh) return ssh[1].replace(/\.git$/i, '');
    const url = new URL(origin);
    if (url.hostname.toLowerCase() === 'github.com') {
      return url.pathname.replace(/^\//, '').replace(/\/$/, '').replace(/\.git$/i, '');
    }
  } catch {
    // Keep Git errors and remote credentials out of the build output.
  }
  return '';
}

const repository = releaseRepository();
if (!/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/.test(repository)) {
  throw new Error('Set a GitHub origin or BRAIN_BLAST_GITHUB_REPOSITORY to owner/repo.');
}
const [owner, repo] = repository.split('/');
const { identity, ...mac } = build.mac;

module.exports = {
  ...build,
  directories: { ...build.directories, output: 'release/github' },
  forceCodeSigning: true,
  mac: { ...mac, hardenedRuntime: true, notarize: true },
  publish: { provider: 'github', owner, repo, private: false, vPrefixedTagName: true }
};
