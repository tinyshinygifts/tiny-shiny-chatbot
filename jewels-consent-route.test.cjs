'use strict';
const assert=require('node:assert/strict'),{createHmac}=require('node:crypto'),{registerJewelsConsent}=require('./jewels-consent-route.cjs');
const now=Date.now(),cfg={enabled:true,shop:'test.myshopify.com',token:'test-token',proxySecret:'test-proxy-secret'};
const q=new URLSearchParams({shop:cfg.shop,path_prefix:'/apps/jewels-consent',timestamp:String(Math.floor(now/1000)),logged_in_customer_id:''});
q.set('signature',createHmac('sha256',cfg.proxySecret).update([...q].map(([k,v])=>k+'='+v).sort().join('')).digest('hex'));
const request={originalUrl:'/api/jewels-consent?'+q,get(k){return {'Origin':'https://jewels.tinyshinygifts.com','X-Forwarded-For':'192.0.2.33','X-Forwarded-Host':'jewels.tinyshinygifts.com'}[k];},is:()=>true,body:{phone:'9000012345',consent:true,consentVersion:'jewels-wa-website-v1'}};
let route, calls=[];
registerJewelsConsent({post(_,fn){route=fn;}},{getConfig:()=>cfg,clock:()=>now,fetcher:async(url,opt)=>{assert.equal(url,'https://test.myshopify.com/admin/api/2026-07/graphql.json');const {query,variables}=JSON.parse(opt.body);calls.push(variables);return {ok:true,json:async()=>query.startsWith('query')?{data:{customers:{nodes:[]}}}:{data:{customerCreate:{userErrors:[],customer:{id:'mock',defaultPhoneNumber:{whatsAppMarketingConsent:{state:'SUBSCRIBED'}}}}}}};}});
async function requestAndRead(req){return new Promise((resolve,reject)=>{const res={code:200,set(){},status(code){this.code=code;return this;},json(payload){resolve([this.code,payload]);}};route(req,res).catch(reject);});}
(async()=>{cfg.enabled=false;assert.equal((await requestAndRead(request))[0],503);cfg.enabled=true;
assert.equal((await requestAndRead({...request,originalUrl:'/api/jewels-consent'}))[0],403);
assert.equal((await requestAndRead({...request,body:{...request.body,consent:false}}))[0],400);assert.equal(calls.length,0);
assert.deepEqual(await requestAndRead(request),[200,{ok:true}]);assert.equal(calls.length,2);assert.equal(calls[1].input.whatsAppMarketingConsent.optInLevel,'SINGLE_OPT_IN');
await requestAndRead(request);await requestAndRead(request);assert.equal((await requestAndRead(request))[0],429);
console.log('Route passed: disabled default, signed proxy, explicit permission, Shopify write, rate limit, no outbound messages.');})().catch(e=>{console.error(e);process.exitCode=1;});