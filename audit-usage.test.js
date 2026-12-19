'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {reconcileAudit, textHash} = require('./audit');
const {parseUsage} = require('./account');

test('同じ文を二度追加し、一度だけ受け取った場合は一件だけ候補に残す', () => {
  const records = ['1','2'].map(messageId => ({
    sessionId:'a', messageId, event:'queued', textHash:textHash('確認')
  }));
  const result = reconcileAudit(records, {a:['確認']});
  assert.equal(result.received.length, 1);
  assert.deepEqual(result.missing.map(x => x.messageId), ['2']);
});
test('待機中と削除済みの文は未着候補から除く', () => {
  const records = [
    {sessionId:'a', messageId:'1', event:'queued'},
    {sessionId:'a', messageId:'2', event:'removed'}
  ];
  const result = reconcileAudit(records, {}, new Set(['1']));
  assert.equal(result.queued.length, 1);
  assert.equal(result.removed.length, 1);
  assert.deepEqual(result.missing, []);
});
test('利用枠の残りと使用済みを取り違えない', () => {
  const buckets = [{window:'weekly',remaining_fraction:0.8},{window:'5h',remaining_fraction:0.3}];
  const data = {groups:[{name:'Gemini',buckets}]};
  const rows = parseUsage(0, JSON.stringify({status:'SUCCESS',command:{data}}));
  assert.deepEqual(rows.map(r=>[r.label,r.remaining,r.percent]), [['週間',80,20],['5時間',30,70]]);
  assert.deepEqual(parseUsage(1,''), []);
});
