import test from 'node:test';
import assert from 'node:assert/strict';
import { createSitesSource, SITES_PATH, type SitesFetch } from '../../scene/sites-source.js';
import { FIXTURE_GALEXII } from '../../sites/fixture.js';
import { publicStatus } from '../../sites/public-status.js';
import { GALEXII } from '../../sites/recipes/galexii.js';
const good=JSON.stringify({sites:[publicStatus(FIXTURE_GALEXII, GALEXII)]});
test('live source uses only the fixed GET/session, updates readers, and refreshes without overlap',async()=>{
  let count=0,updates=0,next:(()=>void)|null=null;
  const source=createSitesSource(async(url,o)=>{assert.equal(url,SITES_PATH);assert.equal(o.method,'GET');assert.equal(o.credentials,'same-origin');assert.equal(o.cache,'no-store');assert.deepEqual(o.headers,{accept:'application/json'});count++;return{status:200,text:async()=>good};},(fn)=>{next=fn;return()=>{next=null;};});
  source.subscribe(()=>updates++);await source.refresh();assert.equal(source.state()?.[0].origin.kind,'live');assert.equal(updates,1);source.start();await new Promise(setImmediate);assert.equal(count,2);assert.ok(next);source.dispose();assert.equal(next,null);assert.equal(source.state(),null);
});
test('authorization/network/schema failures clear old data and never substitute fixtures',async()=>{
  let answer: {status:number;text():Promise<string>}|Error={status:200,text:async()=>good};
  const source=createSitesSource(async()=>{if(answer instanceof Error)throw answer;return answer;});
  await source.refresh();assert.ok(source.state());
  for(const bad of [{status:401,text:async()=>good},{status:403,text:async()=>good},{status:503,text:async()=>good},{status:200,text:async()=>'{bad'},{status:200,text:async()=>JSON.stringify({sites:[FIXTURE_GALEXII]})},{status:200,text:async()=>JSON.stringify({sites:[{id:'unknown'}]})},{status:200,text:async()=>'x'.repeat(150000)},Error('offline')]){answer=bad;await source.refresh();assert.equal(source.state(),null);}
  source.dispose();
});
test('in-flight refresh is single-flight and disposal aborts it without notifying old panels',async()=>{
  let done!:(v:Awaited<ReturnType<SitesFetch>>)=>void,signal!:AbortSignal,calls=0,updates=0;
  const source=createSitesSource(async(_url,o)=>{calls++;signal=o.signal;return new Promise((r)=>{done=r;});});
  source.subscribe(()=>updates++);const pending=source.refresh();await source.refresh();assert.equal(calls,1);source.dispose();assert.equal(signal.aborted,true);done({status:200,text:async()=>good});await pending;assert.equal(updates,0);assert.equal(source.state(),null);
});
