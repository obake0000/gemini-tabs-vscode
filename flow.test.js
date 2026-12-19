'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {TabFlow}=require('./flow');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function harness(savedQueue=[],custom={}){
  const state={messages:[]},started=[];
  let done, fail, stops=0,closes=0;
  const agent={id:'session',stop(){stops++;},close(){closes++;fail(Error('cancel'));}};
  const flow=new TabFlow(state,{savedQueue,timeout:20,notify(){},execute(turn){
    started.push(turn.job.text);turn.agent=agent;turn.sent=true;
    return new Promise((resolve,reject)=>{done=resolve;fail=reject;});
  },...custom});
  return {state,started,flow,agent,stops:()=>stops,closes:()=>closes,
    send:text=>flow.handle({type:'send',text}),act:(type,props)=>flow.handle({type,...props}),
    finish:async()=>{done({stopReason:'end_turn'});await tick();},
    error:async()=>{fail(Error('offline'));await tick();},
    ask:(id='one',kind='allow_once')=>flow.ask(agent,{toolCall:{title:'test'},sessionId:'session',options:[{kind,optionId:id}]})};
}
test('FIFO, removal and promote do not duplicate the running item',async()=>{
  const h=harness();h.send('a');h.send('b');h.send('c');h.send('d');
  h.act('remove',h.state.queue[2]);const pick=h.state.queue[1];
  h.act('promote',pick);h.act('promote',pick);
  assert.equal(h.stops(),1);assert.deepEqual(h.started,['a']);
  await h.finish();await h.finish();await h.finish();
  assert.deepEqual(h.started,['a','c','b']);assert(!h.state.busy);
});
test('stop pauses, removes all pending approvals and resume continues',async()=>{
  const h=harness();h.send('a');const a=h.ask(),b=h.ask();
  h.send('b');h.act('stop');assert.deepEqual(await Promise.all([a,b]),[null,null]);
  await h.finish();assert(h.state.paused);h.send('c');assert.equal(h.started.length,1);
  h.act('resume');await h.finish();await h.finish();assert.deepEqual(h.started,['a','b','c']);
});
test('two simultaneous permissions, obsolete responses and scope',async()=>{
  const h=harness(),other=harness();h.send('a');other.send('b');
  const a=h.ask(),b=h.ask('two');const id=h.state.permission.id;
  h.act('permission',{id,allow:false});assert.equal(await a,null);
  h.act('permission',{id,allow:true});assert(h.state.permission);
  h.act('danger',{enabled:true});assert.equal(await b,'two');
  assert.equal(await h.ask('three'),'three');assert.equal(await h.ask('four','allow_always'),null);
  assert(!other.state.danger);const pending=other.ask();assert(other.state.permission);
  other.flow.dispose();assert.equal(await pending,null);
  h.act('danger',{enabled:false});const manual=h.ask();
  h.act('permission',{id:h.state.permission.id,allow:true});assert.equal(await manual,'one');
  await h.finish();assert.equal(await h.ask(),null);
});
test('unresponsive cancellation closes only the old process once',async()=>{
  const h=harness();h.send('old');h.send('tail');h.act('interrupt',{text:'urgent'});
  await new Promise(r=>setTimeout(r,50));assert.equal(h.closes(),1);
  assert.deepEqual(h.started,['old','urgent']);await h.finish();await h.finish();
  assert.deepEqual(h.started,['old','urgent','tail']);
});
test('connection error before dispatch preserves job, post-dispatch error never retries',async()=>{
  const h=harness();h.send('a');h.send('b');await h.error();assert(h.state.paused);
  assert.deepEqual(h.state.queue.map(q=>q.text),['b']);h.act('resume');await h.finish();
  const f=harness([],{async execute(){throw Error('not connected');}});
  await f.send('original');assert(f.state.paused);assert.equal(f.state.queue[0].text,'original');
});
test('restored queue stays paused and normal until resumed',async()=>{
  const h=harness([{id:'stale',text:'x'},null,{text:'y'}]);assert(!h.state.danger);
  assert.equal(h.started.length,0);h.act('resume');await h.finish();await h.finish();
  assert.deepEqual(h.started,['x','y']);
});
test('disposing while waiting never launches another instruction',async()=>{
  const h=harness();h.send('a');h.send('b');h.flow.dispose();await h.finish();
  assert.deepEqual(h.started,['a']);
});
