import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type http from 'node:http';
import { handleSites, SITES_PATH, sitesRoutes, type SitesCtx } from '../src/server/http/routes/icathos-sites.js';
import { readSites, sitesAnswer, READ_CHILD, type SitesRead } from '../src/server/icathos-sites.js';
import type { OwnerState } from '../src/server/accounts.js';
import type { Session } from '../src/server/auth.js';
import { routes } from '../src/server/http/routes/index.js';

async function call(owner: OwnerState, account: string | undefined, options: { method?: string; url?: string; headers?: Record<string,string>; read?: () => Promise<SitesRead> } = {}) {
  let calls = 0; const ctx: SitesCtx = { cfg: { dataDir: '/private/data' }, accounts: { owner } };
  const result = { status: 0, headers: {} as Record<string,string>, text: '' };
  const res = { writeHead: (status: number, headers: Record<string,string>) => { result.status = status; result.headers = headers; }, end: (text: string) => { result.text = text; } } as unknown as http.ServerResponse;
  const req = { method: options.method ?? 'GET', url: options.url ?? SITES_PATH, headers: options.headers ?? {} } as http.IncomingMessage;
  await handleSites(ctx, { req, res, session: { account: account ? { id: account, name: 'Owner' } : undefined } as Session, path: SITES_PATH, url: new URL('http://office' + SITES_PATH) }, async () => { calls++; return options.read ? options.read() : { ok: true, sites: [] }; });
  return { ...result, calls };
}
test('registered GET uses the existing session, with explicit owner-only and no-store responses', async () => {
  assert.ok(routes.includes(sitesRoutes.status)); assert.equal(sitesRoutes.status.auth, 'session');
  const r = await call({ kind: 'named', id: 'owner' }, 'owner');
  assert.equal(r.status, 200); assert.deepEqual(JSON.parse(r.text), { sites: [] }); assert.equal(r.calls, 1); assert.equal(r.headers['cache-control'], 'no-store');
});
test('no owner, revoked owner, guests and other accounts start no reads', async () => {
  for (const [owner, account] of [[{ kind: 'none' }, 'owner'], [{ kind: 'missing', id: 'owner' }, 'owner'], [{ kind: 'named', id: 'owner' }, undefined], [{ kind: 'named', id: 'owner' }, 'other']] as [OwnerState, string | undefined][]) {
    const r = await call(owner, account); assert.equal(r.status, 403); assert.equal(r.calls, 0); assert.equal(r.headers['cache-control'], 'no-store'); assert.equal(r.text.includes('/private'), false);
  }
});
test('methods, queries (including empty), alternative spelling, body and caller paths start no reads', async () => {
  for (const options of [{ method: 'POST' }, { method: 'HEAD' }, { method: 'DELETE' }, { url: SITES_PATH + '?' }, { url: SITES_PATH + '?path=/private' }, { url: '/api/icathos/%73ites' }, { url: SITES_PATH + '/' }, { headers: { 'content-length': '1' } }, { headers: { 'transfer-encoding': 'chunked' } }]) {
    const r = await call({ kind: 'named', id: 'owner' }, 'owner', options); assert.ok([400,405].includes(r.status)); assert.equal(r.calls, 0);
  }
});
test('owner is re-read after the awaited result, including read failures; no old reading escapes', async () => {
  for (const next of [{ kind: 'none' }, { kind: 'missing', id: 'owner' }, { kind: 'named', id: 'other' }] as OwnerState[]) {
    for (const fails of [false,true]) {
      let current: OwnerState = { kind: 'named', id: 'owner' }, entered = false;
      const ctx: SitesCtx = { cfg: { dataDir: '/private' }, accounts: { get owner() { return current; } } };
      let status=0,text='';
      const res={writeHead:(s:number)=>{status=s;},end:(s:string)=>{text=s;}} as unknown as http.ServerResponse;
      await handleSites(ctx, { req: { method:'GET',url:SITES_PATH,headers:{} } as http.IncomingMessage,res,session:{account:{id:'owner'}} as Session,path:SITES_PATH,url:new URL('http://x'+SITES_PATH) },async()=>{entered=true;await Promise.resolve();current=next;if(fails)throw Error('/private/raw');return {ok:true,sites:[{secret:'never returned'}]};});
      assert.equal(entered,true);assert.equal(status,403);assert.doesNotMatch(text,/secret|private|never returned/);
    }
  }
});
test('reader errors are generic and no-store',async()=>{const r=await call({kind:'named',id:'owner'},'owner',{read:async()=>{throw Error('db.internal.example');}});assert.equal(r.status,503);assert.equal(r.headers['cache-control'],'no-store');assert.equal(r.text.includes('db.internal'),false);});

class Child extends EventEmitter { connected=true; sent:unknown[]=[]; killed=false; send(message:unknown,cb?:(e:Error|null)=>void){this.sent.push(message);cb?.(null);return true;} disconnect(){this.connected=false;} kill(){this.killed=true;return true;} }
test('bridge forks only the read child, with filtered env, one fixed IPC message, and bounded output',async()=>{
  let child!:Child;
  const pending=readSites('/private/data',{root:'/app',env:{PATH:'/bin',GH_TOKEN:'private',NODE_OPTIONS:'--inspect'},fork:((file,args,options)=>{assert.ok(file.endsWith(READ_CHILD));assert.deepEqual(args,[]);assert.deepEqual(options.env,{PATH:'/bin'});assert.deepEqual(options.stdio,['ignore','ignore','ignore','ipc']);assert.equal(options.shell,undefined);child=new Child();return child;}) as never});
  assert.deepEqual(child.sent,[{t:'read-sites',dataDir:'/private/data',appRoot:'/app'}]);child.emit('message',{t:'sites',answer:{sites:[]}});assert.deepEqual(await pending,{ok:true,sites:[]});assert.equal(child.killed,true);
  for(const answer of [{sites:[{repoPath:'/private'}]},{sites:[{name:'0123abcd'.repeat(4)}]},{sites:[{name:'postgresql://secret@db'}]},{sites:[{name:'F:/private'}]},{sites:[{name:'ghp_'+'A'.repeat(36)}]},{sites:[],extra:'raw'},null])assert.deepEqual(sitesAnswer(answer),{ok:false});
});
test('bridge spawn, IPC, exit, unreadable reply and timeout failures return no raw values',async()=>{
  for(const mode of ['spawn','send','exit','error','message','timeout']){
    const r=await readSites('/private',{root:'/app',timeoutMs:10,fork:(()=>{if(mode==='spawn')throw Error('/private');const c=new Child();if(mode==='send')c.send=()=>{throw Error('/private');};else if(mode!=='timeout')setImmediate(()=>c.emit(mode,mode==='message'?{t:'sites',answer:'raw'}:Error('/private')));return c;}) as never});assert.deepEqual(r,{ok:false},mode);
  }
  assert.deepEqual(await readSites('/private',{root:null}),{ok:false});
});


test('the real read-only child with missing settings returns safe unknowns without starting site effects', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const home = mkdtempSync(join(tmpdir(), 'ao-sites-read-'));
  try {
    const result = await readSites(home);
    assert.equal(result.ok, true);
    if (result.ok) { assert.equal((result.sites[0].main as {kind:string}).kind, 'unknown'); assert.equal(JSON.stringify(result).includes(home), false); }
  } finally { rmSync(home, {recursive:true,force:true}); }
});
