import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source=readFileSync('src/utils/registration.js','utf8');
const body=source.split('async function profileMutationRequest(url, options) {')[1].split('\n}\n')[0];
function harness(fetch){let timer,cleared=false,signal;const run=new Function('fetch','AbortController','setTimeout','clearTimeout',`return async (url,options)=>{${body}}`)((url,opts)=>{signal=opts.signal;return fetch(url,opts);},AbortController,(fn,ms)=>{assert.equal(ms,15000);timer=fn;return 1;},()=>{cleared=true;});return {run,timeout:()=>timer(),signal:()=>signal,cleared:()=>cleared};}
test('ответ профиля ограничен по времени, зависший запрос отменяется',async()=>{const h=harness(()=>new Promise(()=>{}));const result=h.run('/test',{method:'PATCH'});h.timeout();await assert.rejects(result,/PROFILE_MUTATION_TIMEOUT/);assert.equal(h.signal().aborted,true);assert.equal(h.cleared(),true);});
test('зависшее чтение тела ответа также ограничено',async()=>{const h=harness(async()=>({ok:true,json:()=>new Promise(()=>{})}));const result=h.run('/test',{method:'POST'});await Promise.resolve();h.timeout();await assert.rejects(result,/PROFILE_MUTATION_TIMEOUT/);assert.equal(h.cleared(),true);});
test('успешный ответ разбирается и таймер снимается',async()=>{const h=harness(async()=>({ok:true,status:200,json:async()=>({ok:true})}));const result=await h.run('/test',{method:'POST'});assert.equal(result.response.status,200);assert.equal(result.data.ok,true);assert.equal(h.cleared(),true);});
