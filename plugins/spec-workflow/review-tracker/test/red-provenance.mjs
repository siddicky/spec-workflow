import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { pinsFound, pinMatches, redTestsChanged } from '../bin/lane-iter.mjs';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'red-provenance-'));
const g = (...args) => execFileSync('git', ['-C', root, ...args], {encoding:'utf8'}).trim();
const file = 'tests/profile.rs';
const write = (s) => fs.writeFileSync(path.join(root,file),s);
const commit = () => {g('add','-A');g('-c','commit.gpgsign=false','commit','-qm','fixture');return g('rev-parse','HEAD');};
try {
  g('init','-q');g('config','user.email','test@localhost');g('config','user.name','Test');fs.mkdirSync(path.join(root,'tests'));
  const baseText = 'fn guard() {\n    assert_eq!(value(), 1);\n}\n';
  write(baseText); const base=commit();
  const test = '// P-1.2: returns one\n#[test]\nfn p_1_2_returns_one() {\n    assert_eq!(value(), 1);\n}\n';
  write(baseText+test); const red1=commit();
  const redText=baseText+test+'// P-1.10: another pin\n#[test]\nfn p_1_10() { assert!(check()); }\n';
  write(redText);const red=commit();
  const change=(text)=>{write(text);return commit();};
  assert.deepEqual(redTestsChanged(root,red,[file],change(redText.replace('fn guard()', 'fn renamed_guard()')),base),[]);
  assert.deepEqual(redTestsChanged(root,red,[file],change(redText.replace('    assert_eq!(value(), 1);','    assert_eq!(value(), 2);')),base),[]); // duplicate old assertion only
  assert.equal(redTestsChanged(root,red,[file],change(redText.replace('fn p_1_2_returns_one()', 'fn changed_pin()')),base)[0].removed_count,1);
  assert.equal(redTestsChanged(root,red,[file],change(redText.replace('fn p_1_10() { assert!(check()); }','fn p_1_10() { assert!(true); }')),base)[0].removed_count,1); // cumulative retries
  assert.equal(redTestsChanged(root,red,[file],change(redText.replace(test, '')),base)[0].removed_count,5);
  assert.equal(redTestsChanged(root,red,[file],change(redText.replace('    assert_eq!(value(), 1);\n}\n// P-1.10', '    assert!(true);\n}\n// P-1.10')),base)[0].removed_count,1);
  assert.deepEqual(redTestsChanged(root,red,[file],change('// green prefix\n'+redText),base),[]);
  assert.equal(redTestsChanged(root,red,[file],change(redText.replace('    assert_eq!(value(), 1);','    assert_eq!(value(), 2);')))[0].removed_count,1); // conservative legacy
  fs.renameSync(path.join(root,file),path.join(root,'tests/renamed.rs'));const renamed=commit();assert.equal(redTestsChanged(root,red,[file],renamed,base)[0].status,'D');
  fs.rmSync(path.join(root,'tests/renamed.rs'));write(redText.replace('assert_eq!(value(), 1);','assert_eq!(value(), 2);'));commit();
  assert.equal(pinsFound(root,[file],['P-1.2'])['P-1.2'].length,1);
  assert.equal(pinMatches(root,[file],['P-1.2'])['P-1.2'][0].line,4);
  assert.deepEqual(pinsFound(root,[file],['P-1.1'])['P-1.1'],[]);
  write('fn p_1_2_returns_one() {}\n');assert.deepEqual(pinsFound(root,[file],['P-1.2'])['P-1.2'],[]);
  write('// helper mentions P-1.2\nfn helper() {}\n');assert.deepEqual(pinMatches(root,[file],['P-1.2'])['P-1.2'],[{file,line:1}]);
  fs.rmSync(path.join(root,file));const deleted=commit();assert.equal(redTestsChanged(root,red,[file],deleted,base)[0].status,'D');
  write(baseText.replace('value(), 1', 'value(), 3'));const replacementRed=commit();
  const replacementHead=change(baseText.replace('value(), 1', 'value(), 4'));
  assert.equal(redTestsChanged(root,replacementRed,[file],replacementHead,base)[0].removed_count,1);
  assert.throws(()=>redTestsChanged(root,red,[file],red,red1+'bad'),/ancestor/);
  console.log('red provenance and canonical pin-tag regressions passed');
} finally {fs.rmSync(root,{recursive:true,force:true});}
