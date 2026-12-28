import test from 'node:test';
import assert from 'node:assert/strict';
import {selectSkills} from '../src/lib/skills.ts';
const a = {name:'A', keywords:'甲，乙', markdown:'# test', enabled:true, priority:1};
test('empty and disabled', () => {
  assert.equal(selectSkills(undefined,'甲').block,'');
  assert.equal(selectSkills([{...a,enabled:false}],'/skill A').block,'');
});
test('manual exact name overrides auto', () => {
  assert.deepEqual(selectSkills([a,{...a,name:'B',keywords:''}],'/skill B\n甲').used,['B · 手动']);
  assert.equal(selectSkills([a],'/skill AA').block,'');
});
test('previous two and current', () => {
  assert.deepEqual(selectSkills([a],'继续',['乙']).used,['A · 近期消息']);
  assert.equal(selectSkills([a],'继续',['乙','丙','丁']).block,'');
  assert.deepEqual(selectSkills([a],'甲').used,['A · 当前消息']);
});
test('priority, limit and whole blocks', () => {
  const list = [1,3,2,4].map(priority=>({...a,name:String(priority),priority}));
  assert.deepEqual(selectSkills(list,'乙').used.map(x=>x[0]),['4','3','2']);
  assert.equal(selectSkills(list.map(s=>({...s,markdown:'x'.repeat(4000)})),'甲').used.length,1);
});
