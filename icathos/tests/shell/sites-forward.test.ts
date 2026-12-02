import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppHandler } from '../../shell/app-protocol.js';
import { APP_ORIGIN } from '../../shell/security.js';
const OFFICE='http://127.0.0.1:4613';
test('exact Sites GET uses the existing office fetch, forwarding Accept only and no private response headers',async()=>{
  const calls:unknown[]=[];
  const handler=createAppHandler({office:OFFICE,appOrigin:APP_ORIGIN,rendererRoot:'/bundle',csp:'default-src none',fetchOffice:async(url,headers)=>{calls.push({url,headers});return new Response('{"sites":[]}',{headers:{'content-type':'application/json','set-cookie':'placeholder','x-private':'placeholder'}});},postOffice:async()=>{throw Error('no POST');},desktopProof:async()=>{throw Error('no proof for GET');},readFile:async()=>{throw Error('not found');}});
  const response=await handler(new Request(APP_ORIGIN+'/api/icathos/sites',{headers:{accept:'application/json',cookie:'placeholder',authorization:'placeholder'}}));
  assert.deepEqual(calls,[{url:OFFICE+'/api/icathos/sites',headers:{accept:'application/json'}}]);assert.equal(response.status,200);assert.equal(response.headers.get('set-cookie'),null);assert.equal(response.headers.get('x-private'),null);assert.equal(response.headers.get('cache-control'),'no-store');
  for(const suffix of ['?','?siteId=x','/','/../sites','%2fextra','#fragment']){
    const before: number=calls.length;
    // A literal request object preserves spelling before URL normalization, as protocol.handle receives it.
    await handler({url:APP_ORIGIN+'/api/icathos/sites'+suffix,method:'GET',headers:new Headers()} as Request);
    assert.equal(calls.length,before,suffix);
  }
  for(const method of ['POST','HEAD','PUT','DELETE','OPTIONS']){const before: number=calls.length;await handler({url:APP_ORIGIN+'/api/icathos/sites',method,headers:new Headers()} as Request);assert.equal(calls.length,before,method);}
});
