import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir,writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { localDate,dateOffset } from '../src/time.js';
import { setAdmin } from './set-admin.js';

process.loadEnvFile(new URL('../.env.test',import.meta.url));
const config=loadConfig();
if([config.databaseUrl,process.env.DATABASE_INIT_URL].some(url=>new URL(url).pathname!=='/web06_test'))throw new Error('管理浏览器验收限于独立测试库');
const runtime=path.resolve(process.env.WEB06_RUNTIME??'D:/web06-runtime');
if(/^c:/i.test(runtime))throw new Error('浏览器运行目录请放在C盘以外');
const temp=path.join(runtime,'browser-temp');await mkdir(temp,{recursive:true});process.env.TEMP=temp;process.env.TMP=temp;
const {chromium}=await import('playwright');
const logs=[],results=[],browserErrors=[];let browser,passed=false;
const backend=await createApp(config,{validateResponses:true,logger:record=>logs.push(record)});
const listener=backend.app.listen(0,'127.0.0.1');await once(listener,'listening');const origin=`http://127.0.0.1:${listener.address().port}`;config.origins.push(origin);
const batch=new Date().toISOString().replace(/[:.]/g,'-'),suffix=Date.now();
try{
 browser=await chromium.launch({channel:'msedge',headless:true,downloadsPath:path.join(runtime,'browser-downloads')});
 const contexts=await Promise.all([browser.newContext(),browser.newContext(),browser.newContext()]);
 const pages=await Promise.all(contexts.map(context=>context.newPage()));
 const call=(page,method,endpoint,body)=>page.evaluate(async({method,endpoint,body})=>{
   const headers=method==='GET'?{}:{'X-CSRF-Token':window.csrfToken};if(body)headers['Content-Type']='application/json';
   const response=await fetch('/api'+endpoint,{method,headers,body:body?JSON.stringify(body):undefined});
   const text=await response.text(),data=text?JSON.parse(text):null;if(data?.csrfToken)window.csrfToken=data.csrfToken;
   return {status:response.status,data,etag:response.headers.get('etag')};
 },{method,endpoint,body});
 for(let i=0;i<3;i++){
   pages[i].on('pageerror',error=>browserErrors.push(error.message));await pages[i].goto(origin+'/api/config');
   await call(pages[i],'GET','/auth/session');
   const username=`admin_browser_${suffix}_${i}`;
   assert.equal((await call(pages[i],'POST','/auth/register',{username,displayName:`管理浏览器${i}`,password:'AdminBrowser-Password-2026'})).status,201);
   assert.equal((await call(pages[i],'POST','/auth/login',{username,password:'AdminBrowser-Password-2026'})).status,200);
 }
 await setAdmin(process.env.DATABASE_INIT_URL,`admin_browser_${suffix}_2`);
 const [a,b,admin]=pages;assert.equal((await call(admin,'GET','/auth/session')).data.user.role,'admin');
 assert.equal((await call(a,'GET','/admin/rooms')).status,403);assert.equal((await call(admin,'GET','/admin/rooms')).status,200);
 const day=dateOffset(localDate(new Date()),1),schedule=await call(a,'GET',`/schedule?date=${day}`);
 const free=schedule.data.items.flatMap(item=>item.cells.filter(cell=>cell.canReserve).map(cell=>({roomId:item.room.id,slotIndex:cell.slotIndex}))).at(-1);assert.ok(free);
 const body={...free,date:day,purpose:'浏览器管理联动验收',attendees:2};
 const reservation=await call(a,'POST','/reservations',body);assert.equal(reservation.status,201);
 const waiting=await call(b,'POST','/waitlists',body);assert.equal(waiting.status,201);
 const before=await call(b,'GET','/me/state'),change={kind:'closure_create',date:day,slotIndexes:[body.slotIndex],reason:'浏览器维护验收'};
 const previewEndpoint=`/admin/rooms/${body.roomId}/availability-changes/preview`,commitEndpoint=`/admin/rooms/${body.roomId}/availability-changes`;
 const pre=await call(admin,'POST',previewEndpoint,change);assert.equal(pre.status,200);
 assert.equal(pre.data.affectedReservations[0].id,reservation.data.reservation.id);assert.equal(pre.data.affectedWaitlists[0].id,waiting.data.id);
 const committed=await call(admin,'POST',commitEndpoint,{change,previewToken:pre.data.previewToken});assert.equal(committed.status,200);assert.equal(committed.data.notificationCount,2);
 const aState=(await call(a,'GET','/me/state')).data,bState=await call(b,'GET','/me/state');
 assert.equal(aState.reservations.length,0);assert.equal(aState.notifications[0].type,'RESERVATION_CANCELLED');
 assert.equal(bState.data.waitlists.length,0);assert.equal(bState.data.notifications[0].type,'WAITLIST_ENDED');assert.notEqual(bState.etag,before.etag);
 const release={kind:'closure_delete',closureId:committed.data.closureId},releasePre=await call(admin,'POST',previewEndpoint,release);
 assert.equal((await call(admin,'POST',commitEndpoint,{change:release,previewToken:releasePre.data.previewToken})).status,200);
 const history=(await call(admin,'GET',`/admin/rooms/${body.roomId}/closures`)).data.items;
 assert.equal(history.find(row=>row.id===release.closureId).status,'released');
 assert.equal((await call(a,'GET','/me/reservations?scope=history')).data.items[0].status,'cancelled');
 assert.equal((await call(b,'GET','/me/waitlists?scope=history')).data.items[0].status,'cancelled');
 const restored=(await call(a,'GET',`/schedule?date=${day}`)).data.items.find(item=>item.room.id===body.roomId).cells[body.slotIndex-1];assert.equal(restored.state,'available');
 assert.equal((await call(admin,'DELETE',`/admin/rooms/${body.roomId}`)).data.code,'ROOM_HAS_HISTORY');
 assert.equal(browserErrors.length,0);assert.equal(logs.filter(record=>record.event==='internal_error').length,0);
 results.push({scenario:'管理员预览封闭并提交，A预约取消且B候补结束，解除后开放恢复并保留历史',passed:true,
   affectedReservationCount:pre.data.affectedReservations.length,affectedWaitlistCount:pre.data.affectedWaitlists.length,
   notificationCount:committed.data.notificationCount,roomId:body.roomId,date:day,slotIndex:body.slotIndex});
 passed=true;console.log(JSON.stringify({passed,browser:browser.version(),contexts:3}));
}finally{
 const version=browser?.version();await browser?.close();listener.closeIdleConnections();await new Promise(resolve=>listener.close(resolve));await backend.close();
 const dir=fileURLToPath(new URL('../evidence/第三层/',import.meta.url));await mkdir(dir,{recursive:true});
 await writeFile(path.join(dir,`${batch}-browser.json`),JSON.stringify({batch,passed,browser:version,
   scope:'本机Edge的三个隔离上下文通过真实接口验证管理员与用户的联动；产品页面由甲后续接入',results,browserErrors,logs},null,2));
}
