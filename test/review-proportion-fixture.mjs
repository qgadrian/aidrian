// The fixture of the proportion stop's tests (review-proportion-stop, review-proportion-scope): a repository whose
// base branch allows full autonomy, or a given config, served by the forge as GitHub does, and the two rounds whose fix
// outgrows the change. Temporary repositories come from the review-run fixture.
import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { found, finding, repo, scripted } from './review-run-fixture.mjs';

export const ALLOW = { autonomy: { full: { allow: true } } };
export const baseConfig = { version: 1, github: { maxReviewRounds: 6, extraRounds: 'off' }, ...ALLOW };
export const src = (n) => `export const app = ${n};\n${'// pad\n'.repeat(29)}`;
// A fix past half of what the pull request first added, so round 2 raises `bloating`. It only adds lines: a fix that
// removes a line from a first file turns the stop's split off (proportion.mjs overflowBase).
export const grown = () => `${src(2)}${[...Array(60).keys()].map((i) => `export const n${i} = ${i};`).join('\n')}\n`;
export const outside = (more = {}) => ({ file: 'src/other.js', line: 3, title: 'the other module logs too much', body: 'x', severity: 'medium', ...more });
export const inside = { file: 'src/app.js', line: 20, title: 'the name reads as a number', body: 'x', severity: 'medium' };

// A repository whose base branch allows full autonomy, or `config`, served by the forge as GitHub does, with this
// machine's switch `local` (`on` by default, `off` to keep it off).
export function stopRepo(t, { local = 'on', config = baseConfig, change = (write) => write('src/app.js', src(2)), baseFiles = {} } = {}) {
  // process-proof: the stop reads which files the pull request first changed, and each fix's size, from git commits.
  const r = repo(t, { baseConfig: config, change, baseFiles });
  writeFileSync(path.join(r.dir, '.git/info/exclude'), '.aidrian.local.json\n');
  writeFileSync(path.join(r.dir, '.aidrian.local.json'), JSON.stringify({ autonomy: { full: { enabled: local === 'on' } } }));
  Object.assign(r.forge, {
    repository: () => ({ default_branch: 'main' }),
    // The review trail the filing reads the bot's verdict from (round-cap-filed.mjs botOf): by default, one where the
    // bot has not reviewed the head yet, a verdict still pending, on the pull request's base.
    // process-proof: the trail names the pull request's head, the fixture repository's current commit.
    reviewTrail: () => ({ head: r.git('rev-parse', 'HEAD'), base: 'main', reviews: [], reviewsComplete: true, comments: [], commentsComplete: true, ...r.trail }),
    contents: (_repo, file) => {
      if (file !== '.aidrian/config.json') throw Object.assign(new Error('gh: Not Found (HTTP 404)'), { stderr: 'gh: Not Found (HTTP 404)' });
      return { type: 'file', encoding: 'base64', content: Buffer.from(JSON.stringify(config)).toString('base64') };
    },
  });
  return r;
}

// Round 1 on the change, then a push past half of it that also reaches into src/other.js, a file the change never
// touched at first (a reviewer records a finding's file only inside the diff), reviewed as round 2 with `second`.
export async function twoRounds(r, second) {
  const seen = scripted(found(finding), found(...second));
  const first = await r.step({ exec: seen.exec });
  r.write('src/app.js', grown());
  r.write('src/other.js', 'export const other = 1;\n// log\n// log\n');
  const head = r.commit();
  return { first, second: await r.step({ exec: seen.exec }), head, seen };
}

