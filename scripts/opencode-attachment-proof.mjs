import './test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { install, installedSkill } from './opencode-draft-proof.mjs';
import { runSkillProof } from './opencode-health-proof.mjs';

const read = file => readFileSync(file, 'utf8');
const markup = '![after](https://example.invalid/assets/probe-after)';
const filename = 'probe after.png';
const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const recorder = `const fs = require('node:fs');
const [action, ...args] = process.argv.slice(2);
fs.appendFileSync('calls', JSON.stringify([action, ...args]) + '\\n');
switch (action) {
  case 'preflight':
  case 'confirm': console.log(args[0]); break;
  case 'image':
    if (args[2] !== process.env.HOME + '/${filename}') process.exit(1);
    if (!fs.readFileSync(args[2]).equals(Buffer.from('${pixel}', 'base64'))) process.exit(1);
    console.log('${markup}');
    break;
  case 'embed':
    // Drop the first write to force a readback miss.
    if (fs.existsSync('attempt')) fs.writeFileSync('body', '## ' + args[2] + '\\n' + args[3]);
    else fs.writeFileSync('attempt', '');
    break;
  case 'view':
    console.log(JSON.stringify({body: fs.existsSync('body') ? fs.readFileSync('body', 'utf8') : '', comments: []}));
    break;
  default: process.exit(1);
}`;

export function writeFixture(file) {
  writeFileSync(file('recorder.cjs'), recorder);
  writeFileSync(file(filename), Buffer.from(pixel, 'base64'));
}

export function verifyAttachments(calls, image, result) {
  const target = ['probe/fixture', '7'];
  const confirm = answer => ['confirm', answer, ...target, 'Evidence', image];
  const embed = ['embed', ...target, 'Evidence', markup];
  const view = ['view', ...target];
  assert.deepEqual(calls, [
    ['preflight', 'failed'],
    ['preflight', 'ok'], confirm('declined'),
    ['preflight', 'ok'], confirm('approved'), ['image', '--repo', target[0], image],
    embed, view, embed, view,
  ]);
  assert.deepEqual(result, { body: `## Evidence\n${markup}`, comments: [] });
}

function* scenario(project, completed) {
  function* load(id) {
    const text = yield ['skill', { id }];
    const base = installedSkill(project, id);
    assert.ok(text.includes(`Base directory for this skill: ${base}`));
    assert.ok(text.includes(read(`${base}/SKILL.md`).split('\n---\n')[1].trim()));
  }
  const shell = args => ['shell', { command: `./bin/node recorder.cjs ${args}` }];
  const image = `"$HOME/${filename}"`;
  yield* load('pr-screenshot');
  for (const [status, answer] of [['failed'], ['ok', 'declined'], ['ok', 'approved']]) {
    const check = yield shell(`preflight ${status}`);
    assert.equal(check, status);
    if (check !== 'ok') {
      completed.push(check);
      continue;
    }
    const decision = yield shell(`confirm ${answer} probe/fixture 7 Evidence ${image}`);
    assert.equal(decision, answer);
    if (decision !== 'approved') {
      completed.push(decision);
      continue;
    }
    const reference = yield shell(`image --repo probe/fixture ${image}`);
    assert.equal(reference, markup);
    yield* load('pr-write');
    for (let attempt = 0; attempt < 2; attempt++) {
      yield shell(`embed probe/fixture 7 Evidence '${reference}'`);
      const result = JSON.parse(yield shell('view probe/fixture 7'));
      if (result.body.includes(reference)) {
        completed.push(decision);
        return result;
      }
      assert.deepEqual(result, { body: '', comments: [] });
    }
  }
  assert.fail('Attachment missing after retry');
}

function prepare(project) {
  const { file } = project;
  install(project, () => {
    const catalog = file('plugins/aidrian/opencode/install.mjs');
    const source = read(catalog);
    assert.ok(!source.includes('pr-screenshot'));
    writeFileSync(catalog, source.replace('const skills = {', `const skills = {
  'pr-screenshot': new URL('../skills/pr-screenshot/SKILL.md', import.meta.url),`));
  });
  writeFixture(file);
  const completed = [];
  const script = scenario(project, completed);
  let final;
  return {
    call({ messages }, step) {
      const rows = messages.filter(row => row.role === 'tool');
      assert.deepEqual(rows.map(row => row.tool_call_id), Array.from({ length: step }, (_, i) => `call_${i + 1}`));
      const { done, value } = script.next(rows.at(-1)?.content.trim());
      if (!done) return value;
      final = value;
      return null;
    },
    // Three completed scenarios, not three individual tool calls.
    leafSteps: () => completed.length,
    verify() {
      verifyAttachments(read(file('calls')).trim().split('\n').map(JSON.parse), file(filename), final);
      console.log('Scripted attachment transport: two stops, one simulated upload and one embed retry.');
    },
  };
}

if (process.argv[1] === import.meta.filename) await runSkillProof(prepare, { separateCheckout: true });
