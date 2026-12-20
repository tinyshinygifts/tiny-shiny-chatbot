'use strict';
const {createHmac}=require('node:crypto');
const {isIP}=require('node:net');
const {saveWebsite,verifiedProxy,websiteSubmission}=require('./jewels-website-consent.cjs');
const origin='https://jewels.tinyshinygifts.com';
const prefix='/apps/jewels-consent';
const shopPattern=/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;
function registerJewelsConsent(app,{getConfig,fetcher=globalThis.fetch,clock=Date.now,welcome=null}){
  // Bounded throttling for this single-instance service. No raw numbers or IPs are retained here.
  const attempts=new Map();
  const hour=3600000;
  function limit(keys,now){
    for(const [key,value] of attempts)if(value.until<=now)attempts.delete(key);
    if(attempts.size>10000||keys.some(([key,max])=>(attempts.get(key)?.count??0)>=max))return false;
    for(const [key,max] of keys){const prior=attempts.get(key);attempts.set(key,{count:(prior?.count??0)+1,until:prior?.until??now+hour});}
    return true;
  }
  app.post('/api/jewels-consent',async (req,res)=>{
    res.set('Cache-Control','no-store');
    const fail=(status,code)=>res.status(status).json({ok:false,code});
    let cfg;
    try{cfg=getConfig();}catch{return fail(503,'unavailable');}
    if(!cfg?.enabled||!shopPattern.test(cfg.shop??'')||!cfg.token||cfg.token==='********'||!cfg.proxySecret)return fail(503,'unavailable');
    const now=clock();
    // The signed shop and proxy path are mandatory. If the proxy forwards Origin, accept only the Jewels storefront.
    if(!verifiedProxy(req.originalUrl,{shop:cfg.shop,prefix,secret:cfg.proxySecret},now))return fail(403,'invalid_request');
    const sentOrigin=req.get('Origin');
    const forwardedHost=req.get('X-Forwarded-Host');
    if((sentOrigin&&sentOrigin!==origin)||(forwardedHost&&forwardedHost!==new URL(origin).host&&forwardedHost!==cfg.shop))return fail(403,'invalid_request');
    if(!req.is('application/json')||Array.isArray(req.body)||!req.body||Object.keys(req.body).some(k=>!['phone','consent','consentVersion','website','firstName','lastName','email'].includes(k))||JSON.stringify(req.body).length>1200)return fail(400,'invalid_request');
    const submission=websiteSubmission(req.body,now);
    if(!submission)return fail(400,'consent_required');
    const h=s=>createHmac('sha256',cfg.proxySecret).update('jewels-rate-v1:'+s).digest('hex');
    const parts=String(req.get('X-Forwarded-For')??'').split(',').map(s=>s.trim()).filter(isIP);
    const ip=parts[0]??'missing';
    if(!limit([['ip:'+h(ip),10],['phone:'+h(submission.phone),3],['global',150]],now))return fail(429,'try_later');
    async function gql(query,variables){
      const upstream=await fetcher('https://'+cfg.shop+'/admin/api/2026-07/graphql.json',{
        method:'POST',redirect:'error',headers:{'X-Shopify-Access-Token':cfg.token,'Content-Type':'application/json'},
        body:JSON.stringify({query,variables}),signal:AbortSignal.timeout(8000)
      });
      const body=await upstream.json();
      if(!upstream.ok||body?.errors?.length||!body?.data)throw new Error('Shopify consent request failed');
      return body.data;
    }
    try{
      if(submission.profile&&welcome?.blocked(submission.phone))return fail(409,'previous_opt_out');
      const result=await saveWebsite(submission,gql,{returnOutcome:true});
      if(submission.profile&&result.newOptIn&&welcome) {
        // Keep the signup successful if the independent outbound message fails.
        void Promise.resolve().then(()=>welcome.send({phone:submission.phone,customerId:result.id,shop:cfg.shop}))
          .catch(()=>console.warn('Jewels welcome dispatch failed'));
      }
      return res.json({ok:true});
    }
    catch(err){if(err.message==='Previous opt-out requires separately verified re-subscription')return fail(409,'previous_opt_out');
      if(err.message==='Existing profile conflict')return fail(409,'details_not_saved');
      return fail(503,'unavailable');}
  });
}
module.exports={registerJewelsConsent};
