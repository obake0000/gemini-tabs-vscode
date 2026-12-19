'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {ActivityLog}=require('./activity');
const thought=text=>({sessionUpdate:'agent_thought_chunk',content:{type:'text',text}});
const call=(id,cmd)=>({sessionUpdate:'tool_call',toolCallId:id,status:'in_progress',
  kind:'execute',name:'run_command',rawInput:{CommandLine:cmd,toolSummary:'確認'}});
const done=(id,text)=>({sessionUpdate:'tool_call_update',toolCallId:id,status:'completed',
  content:[{type:'content',content:{type:'text',text}}]});

test('並行実行は操作IDで照合し、待機から完了まで行を増やさない',()=>{
  const rows=[],log=new ActivityLog(rows);
  log.update(thought('表示'));log.update(thought('要約'));
  log.update(call('a','Get-ChildItem'));
  log.update({sessionUpdate:'tool_call_update',toolCallId:'a',status:'pending'});
  log.update(call('b','bash -lc pwd'));
  log.update(done('b','/tmp'));
  log.update(done('a','Command exited with code 0.\n\nCommand output:\nfile1'));
  log.finish();
  assert.equal(rows.length,3);
  assert.equal(rows[0].text,'表示要約');assert.equal(rows[0].active,false);
  assert.equal(typeof rows[0].seconds,'number');
  assert.deepEqual(rows.slice(1).map(r=>[r.name,r.text,r.input,r.output,r.status]),[
    ['PowerShell','確認','Get-ChildItem','file1','completed'],['Bash','確認','bash -lc pwd','/tmp','completed']]);
});
test('履歴の再生時間は表示しない。出力が一度に来る場合も拾う',()=>{
  const rows=[],log=new ActivityLog(rows,true);
  log.update(thought('要約'));
  log.update({...call('p','python -X utf8 script.py'),status:'completed',rawOutput:{output:'OK'}});
  log.update({sessionUpdate:'tool_call',toolCallId:'v',name:'view_file',args:{AbsolutePath:'C:\\abc.txt',toolSummary:'ファイル確認'},status:'completed'});
  log.finish();
  assert.equal(rows[0].seconds,undefined);assert.equal(rows[1].name,'Python');
  assert.equal(rows[1].output,'OK');assert.equal(rows[2].name,'Read');assert.match(rows[2].input,/abc\.txt/);
});
test('中止したときに完了済みの表示を変えず、次の指示と混同しない',()=>{
  const rows=[],log=new ActivityLog(rows);
  log.update(call('a','pwsh'));log.update(done('a','ok'));log.update(call('b','node index'));
  log.finish(true);log.update(call('b','cmd /c dir'));log.finish();
  assert.deepEqual(rows.map(r=>r.status),['completed','cancelled','unknown']);
});
test('画像データをテキストに混ぜず、大きな出力は前後を残す',()=>{
  const rows=[],log=new ActivityLog(rows);
  log.update({sessionUpdate:'tool_call',toolCallId:'i',name:'window_snapshot',content:[{type:'content',content:{type:'image',data:'test'}}]});
  log.update(done('x','START'+'a'.repeat(40000)+'END'));
  log.finish();
  assert.equal(rows[0].output,'[画像]');
  assert.match(rows[1].output,/^START.*\n.*省略.*\n.*END$/);
});
