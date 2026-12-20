'use strict';
const {createHmac,timingSafeEqual}=require('node:crypto');
function phoneOf(v){
  const n=String(v??'').trim().replace(/[\s()-]/g,'');
  return /^(?:\+?91)?[6-9]\d{9}$/.test(n)?'+91'+n.slice(-10):null;
}
function verifiedProxy(rawUrl, {shop,prefix,secret}, now=Date.now()){
  if(!secret||!shop||!prefix||typeof rawUrl!=='string'||rawUrl.length>4096)return false;
  const params=new URL(rawUrl,'https://unused.invalid').searchParams;
  const sig=params.get('signature');
  if(!/^[0-9a-f]{64}$/i.test(sig??'')||['signature','shop','path_prefix','timestamp'].some(k=>params.getAll(k).length!==1))return false;
  if(params.get('shop')!==shop||params.get('path_prefix')!==prefix||!/^\d{10}$/.test(params.get('timestamp')??''))return false;
  if(Math.abs(Math.floor(now/1000)-Number(params.get('timestamp')))>120)return false;
  params.delete('signature');
  const canonical=[...new Set(params.keys())].map(k=>k+'='+params.getAll(k).join(',')).sort().join('');
  return timingSafeEqual(Buffer.from(sig,'hex'),createHmac('sha256',secret).update(canonical).digest());
}
function cleanName(v){
  if(typeof v!=='string')return null;
  const n=v.trim().normalize('NFC');
  return /^(?=.{1,60}$)[\p{L}\p{M}][\p{L}\p{M} .’'-]*$/u.test(n)?n:null;
}
function cleanEmail(v){
  if(typeof v!=='string')return null;
  const e=v.trim().toLowerCase();
  return e.length<=254&&/^[a-z0-9!#$%&'*+/=?^_`{|}~.-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(e)?e:null;
}
function websiteSubmission(input, now=Date.now()){
  const phone=phoneOf(input?.phone);
  if(!phone||input?.consent!==true||input?.website)return null;
  const grantedAt=new Date(now).toISOString();
  if(input?.consentVersion==='jewels-wa-website-v1'){
    if(['firstName','lastName','email'].some(k=>Object.hasOwn(input,k)))return null;
    return {phone,grantedAt};
  }
  if(input?.consentVersion!=='jewels-wa-website-v2')return null;
  const firstName=cleanName(input.firstName),lastName=cleanName(input.lastName),email=cleanEmail(input.email);
  if(!firstName||!lastName||!email)return null;
  return {phone,grantedAt,profile:{firstName,lastName,email}};
}
const lookup='query ByPhone($filter: String!) { customers(first: 3, query: $filter) { nodes { id defaultPhoneNumber { phoneNumber whatsAppMarketingConsent { state updatedAt } } } } }';
const lookupProfile='query ByPhoneAndEmail($filter: String!) { customers(first: 3, query: $filter) { nodes { id defaultEmailAddress { emailAddress } defaultPhoneNumber { phoneNumber whatsAppMarketingConsent { state updatedAt } } } } }';
const update='mutation SaveConsent($input: CustomerWhatsAppMarketingConsentUpdateInput!) { customerWhatsAppMarketingConsentUpdate(input: $input) { userErrors { code } customerPhoneNumber { phoneNumber whatsAppMarketingConsent { state } } } }';
const create='mutation SaveNew($input: CustomerInput!) { customerCreate(input: $input) { userErrors { field } customer { id defaultPhoneNumber { phoneNumber whatsAppMarketingConsent { state } } } } }';
async function saveWebsite(submission, graphql, {returnOutcome=false}={}){
  const outcome=(id,newOptIn)=>returnOutcome?{id,newOptIn}:id;
  if(!submission||phoneOf(submission.phone)!==submission.phone||!Number.isFinite(Date.parse(submission.grantedAt)))throw new Error('Valid consent required');
  const {phone,grantedAt,profile}=submission;
  const findExact=async()=>{
    const result=await graphql(profile?lookupProfile:lookup,{filter:'phone:"'+phone+'"'});
    if(!Array.isArray(result?.customers?.nodes))throw new Error('Customer lookup unavailable');
    const exact=result.customers.nodes.filter(x=>phoneOf(x?.defaultPhoneNumber?.phoneNumber)===phone);
    if(exact.length>1)throw new Error('Ambiguous customer record');
    return exact[0];
  };
  const consent={state:'SUBSCRIBED',optInLevel:'SINGLE_OPT_IN',updatedAt:grantedAt};
  let customer=await findExact();
  if(!customer){
    const data=await graphql(create,{input:{phone,whatsAppMarketingConsent:consent,...(profile??{})}});
    const payload=data?.customerCreate;
    if(Array.isArray(payload?.userErrors)&&!payload.userErrors.length&&payload?.customer?.defaultPhoneNumber?.whatsAppMarketingConsent?.state==='SUBSCRIBED')return outcome(payload.customer.id,true);
    customer=await findExact();
    if(!customer)throw new Error('Shopify rejected customer creation');
  }
  // A public marketing form cannot rewrite an existing identity, or merge phone/email mismatches.
  if(profile&&cleanEmail(customer.defaultEmailAddress?.emailAddress)!==profile.email)throw new Error('Existing profile conflict');
  const prior=customer.defaultPhoneNumber.whatsAppMarketingConsent;
  if(prior?.state==='SUBSCRIBED')return outcome(customer.id,false);
  if(prior?.state==='UNSUBSCRIBED')throw new Error('Previous opt-out requires separately verified re-subscription');
  if(prior?.updatedAt&&Date.parse(prior.updatedAt)>Date.parse(grantedAt))throw new Error('A newer consent choice already exists');
  const data=await graphql(update,{input:{customerId:customer.id,whatsAppMarketingConsent:consent}});
  const payload=data?.customerWhatsAppMarketingConsentUpdate;
  if(!Array.isArray(payload?.userErrors)||payload.userErrors.length||payload?.customerPhoneNumber?.whatsAppMarketingConsent?.state!=='SUBSCRIBED')throw new Error('Shopify rejected consent update');
  return outcome(customer.id,true);
}

module.exports={phoneOf,verifiedProxy,websiteSubmission,saveWebsite};
