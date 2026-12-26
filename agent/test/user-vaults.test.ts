import test from "node:test"; import assert from "node:assert/strict";
import { seedState, taxCsv } from "../src/store.ts";
import { checkUserVault, upsertRegistration, verifyVault } from "../src/user-vaults.ts";
const owner="GDOQR27Q3H7AQ46PWCBPMIFA7ULWFPXWC55KBQV3RX6OT2NZMO2RNZJP";
const agent="GDH2636GEZKFSOU6MRDLTVE6DY3DE5NOMCGQT4X7OREZ5AS3YESQMRJF";
const cid="CAZEX3YVY2UM3ETHTVMPUQIALCAKQKH4MFYXL2IPITRDYSOABSLM7ESI";
const vault=(deposit="10",paused=false,ag=agent)=>({contractId:cid,balanceXlm:"110",yourDepositXlm:deposit,paused,policy:{agent:ag,maxPerHarvestXlm:"100",thresholdBps:1000,expiry:1999999999}});
function setup(cost=0.42){const st=seedState();const reg=upsertRegistration(st,{owner,contractId:cid,shared:false,country:"NG",lot:{id:"l1",asset:"XLM",amount:10,costPerUnitUsd:cost,acquiredAt:"2026-09-01"}});return{st,reg};}
test("register dedupes lot and verify rejects wrong agent/no deposit",()=>{
 const{st,reg}=setup(); upsertRegistration(st,{owner,contractId:cid,shared:false,country:"NG",lot:{id:"l2",asset:"XLM",amount:10,costPerUnitUsd:0.42,acquiredAt:"2026-09-01"}});
 assert.equal(reg.lots.length,1); assert.equal(verifyVault(reg,vault()),null);
 assert.match(verifyVault(reg,vault("0"))!,/No deposit/); assert.match(verifyVault(reg,vault("10",false,owner))!,/does not authorize/);});
test("user vault harvest swaps, records receipt, updates basis, CSV, idempotent",async()=>{
 const{st,reg}=setup(); let swaps=0,records=0;
 const deps={readVault:async()=>vault(),price:async()=>({asset:"XLM",priceUsd:0.26,source:"demo price",fetchedAt:new Date().toISOString()}),
  swap:async()=>{swaps++;return{mode:"live-testnet" as const,sellTxHash:"sell",rebuyTxHash:"buy",note:"ok"};},
  recordHarvest:async()=>{records++;return"receipt";}};
 const r=await checkUserVault(st,reg,deps);
 assert.equal(r.decision.action,"harvest"); assert.equal(r.scope?.label,"User vault"); assert.equal(r.proofTxHash,"receipt");
 assert.equal(reg.lots[0].costPerUnitUsd,0.26); assert.match(taxCsv(st),new RegExp(cid));
 const r2=await checkUserVault(st,reg,deps); assert.equal(r2.decision.action,"skip"); assert.equal(swaps,1); assert.equal(records,1);});
test("user vault skip plain reason and paused",async()=>{
 const{st,reg}=setup(0.27); const deps={readVault:async()=>vault(),price:async()=>({asset:"XLM",priceUsd:0.26,source:"demo price",fetchedAt:new Date().toISOString()})};
 const r=await checkUserVault(st,reg,deps); assert.equal(r.decision.action,"skip"); assert.match(r.decision.reason,/No purchase is down 10%/);
 const s2=setup(); const r2=await checkUserVault(s2.st,s2.reg,{...deps,readVault:async()=>vault("10",true)});
 assert.match(r2.decision.reason,/Paused/);});
