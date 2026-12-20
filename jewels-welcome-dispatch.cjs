'use strict';
const {createHash}=require('node:crypto');
const {phoneOf}=require('./jewels-website-consent.cjs');
function createWelcomeDispatch({getMode,getTestPhone,blocked,configured,ledger,send,clock=Date.now}){
  return {blocked,async send({phone,customerId,shop}){
    const mode=getMode(), number=phoneOf(phone);
    if(!number||!customerId||!shop||!['test','live'].includes(mode))return 'disabled';
    if(mode==='test'&&number!==phoneOf(getTestPhone()))return 'outside_test';
    if(blocked(number)||!configured())return 'blocked';
    const collection=ledger();
    if(!collection)return 'ledger_unavailable';
    const id=createHash('sha256').update(shop+'|'+customerId+'|jewels_website_welcome').digest('hex');
    try{await collection.insertOne({_id:id,status:'claimed',createdAt:new Date(clock())});}
    catch(err){if(err?.code===11000)return 'already_claimed';throw err;}
    let status='not_sent';
    try{
      if(!blocked(number)){
        const reply=await send(number);
        status=(reply?.ok&&reply?.whatsappMessageId)?'accepted':'not_accepted';
      }
    }catch{status='unknown';}
    // No automated retry of a claimed message: a timeout can mean Meta already accepted it.
    await collection.updateOne({_id:id},{$set:{status,finishedAt:new Date(clock())}});
    return status;
  }};
}
module.exports={createWelcomeDispatch};
