import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { readFile, readdir, realpath, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { createPool } from '../src/db.js';
import { loadConfig } from '../src/config.js';
import { slotTimes, localDate, dateOffset } from '../src/time.js';
import { setAdmin } from '../scripts/set-admin.js';

process.loadEnvFile(new URL('../.env.test', import.meta.url));
const config = loadConfig();
if ([config.databaseUrl,process.env.DATABASE_INIT_URL].some(url=>new URL(url).pathname!=='/web06_test')) throw new Error('第三层测试限于独立测试库');
const owner = createPool(process.env.DATABASE_INIT_URL), cases=[],requests=[],logs=[];
const batch = new Date().toISOString().replace(/[:.]/g,'-');
const day='2030-01-07',roomA='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',roomB='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab',roomC='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac';
const seed = (await readFile(new URL('../../database/seed.sql',import.meta.url),'utf8')).split('INSERT INTO rooms')[1];
let now=new Date(`${day}T07:00:00+08:00`),backend,listener,base,currentCase;
function clientFor(url) {
  return {cookie:'',token:'',async request(method,path,body,options={}){
    const headers={...(this.cookie?{Cookie:this.cookie}:{}),...options.headers};
    if(method!=='GET'&&options.security!==false){headers.Origin??='http://127.0.0.1:3001';headers['X-CSRF-Token']??=this.token;}
    if(body!==undefined)headers['Content-Type']='application/json';
    const started=performance.now();const response=await fetch(url+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
    const text=await response.text(),data=text?JSON.parse(text):null;
    if(response.headers.getSetCookie().length)this.cookie=response.headers.getSetCookie()[0].split(';')[0];if(data?.csrfToken)this.token=data.csrfToken;
    requests.push({case:currentCase,phase:options.phase??'normal',method,path,status:response.status,code:data?.code,durationMs:Number((performance.now()-started).toFixed(3))});
    return {status:response.status,data,text,headers:response.headers};
  }};
}
async function account(index){
  const client=clientFor(base),username=`l3_${Date.now()}_${index}`;await client.request('GET','/auth/session');
  assert.equal((await client.request('POST','/auth/register',{username,displayName:`管理验收${index}`,password:'Layer3Only-Password-2030'})).status,201);
  const login=await client.request('POST','/auth/login',{username,password:'Layer3Only-Password-2030'});assert.equal(login.status,200);client.user=login.data.user;return client;
}
const input=(roomId=roomA,slotIndex=2,date=day)=>({roomId,date,slotIndex,purpose:'管理变更验证',attendees:3});
const close=(slotIndexes=[2],date=day)=>({kind:'closure_create',date,slotIndexes,reason:'设备维护'});
const weekly=(closed=[2])=>({kind:'weekly',days:Array.from({length:7},(_,i)=>({weekday:i+1,slotIndexes:[1,2,3,4,5,6].filter(slot=>i!==0||!closed.includes(slot))}))});
const roomInput=()=>({name:'新增研讨室',location:'实验楼',capacity:6,description:'管理接口验收'});
const previewPath=id=>`/admin/rooms/${id}/availability-changes/preview`,commitPath=id=>`/admin/rooms/${id}/availability-changes`;
async function reserve(client,body=input()){const result=await client.request('POST','/reservations',body);assert.equal(result.status,201,JSON.stringify(result.data));return result.data.reservation;}
async function join(client,body=input()){const result=await client.request('POST','/waitlists',body);assert.equal(result.status,201,JSON.stringify(result.data));return result.data;}
async function preview(client,change=close(),id=roomA){const result=await client.request('POST',previewPath(id),change);assert.equal(result.status,200,JSON.stringify(result.data));return result.data;}
async function commit(client,change,pre,id=roomA,options={}){return client.request('POST',commitPath(id),{change,previewToken:pre.previewToken},options);}
async function reset(){now=new Date(`${day}T07:00:00+08:00`);await owner.query('TRUNCATE rooms RESTART IDENTITY CASCADE');await owner.query('INSERT INTO rooms'+seed);}
async function runCase(t,name,work){await t.test(name,async()=>{currentCase=name;await reset();const start=performance.now();try{await work();cases.push({name,passed:true,durationMs:Number((performance.now()-start).toFixed(3))});}catch(error){cases.push({name,passed:false,message:error.message});throw error;}});}
async function stale(result){assert.equal(result.status,409,JSON.stringify(result.data));assert.equal(result.data.code,'PREVIEW_STALE');}

test('第三层管理与预览事务验收',async t=>{
 try{
  await owner.query('TRUNCATE users,user_sessions RESTART IDENTITY CASCADE');await reset();
  backend=await createApp(config,{clock:()=>new Date(now),validateResponses:true,rateLimitMax:1000,logger:record=>logs.push({case:currentCase,...record})});
  listener=backend.app.listen(0,'127.0.0.1');await once(listener,'listening');base=`http://127.0.0.1:${listener.address().port}/api`;
  const root=await account(0),root2=await account(1),a=await account(2),b=await account(3),c=await account(4);
  await setAdmin(process.env.DATABASE_INIT_URL,root.user.username);await setAdmin(process.env.DATABASE_INIT_URL,root2.user.username);
  await runCase(t,'01 八个管理操作均检查身份和角色，包含路径大小写',async()=>{
    const operations=[['GET','/admin/rooms'],['POST','/admin/rooms',roomInput()],['PATCH',`/admin/rooms/${roomA}`,{description:'更新'}],['DELETE',`/admin/rooms/${roomA}`],
      ['GET',`/admin/rooms/${roomA}/weekly-openings`],['GET',`/admin/rooms/${roomA}/closures`],['POST',previewPath(roomA),close()],['POST',commitPath(roomA),{change:close(),previewToken:'x'.repeat(40)}]];
    for(const [method,path,body]of operations){assert.equal((await clientFor(base).request(method,path,body)).status,401);assert.equal((await a.request(method,path,body)).status,403);}
    assert.equal((await a.request('GET','/ADMIN/rooms')).status,403);assert.equal((await a.request('POST','/AdMiN/rooms',roomInput())).status,403);
    assert.equal((await root.request('GET','/auth/session')).data.user.role,'admin');
  });
  await runCase(t,'02 管理员脚本要求数据库所有者及已注册账号',async()=>{
    await assert.rejects(setAdmin(config.databaseUrl,a.user.username),/数据库所有者/);
    await assert.rejects(setAdmin(process.env.DATABASE_INIT_URL,'no_such_registered_user'),/注册/);
    await assert.rejects(setAdmin(process.env.DATABASE_INIT_URL,"x';drop table users"),/username/);
    assert.equal((await setAdmin(process.env.DATABASE_INIT_URL,root.user.username)).role,'admin');
  });
  await runCase(t,'03 管理写操作检查CSRF令牌和来源',async()=>{
    assert.equal((await root.request('POST','/admin/rooms',roomInput(),{security:false})).data.code,'CSRF_INVALID');
    assert.equal((await root.request('POST','/admin/rooms',roomInput(),{headers:{Origin:'http://evil.example'}})).status,403);
    assert.equal((await root.request('POST',previewPath(roomA),close(),{headers:{'X-CSRF-Token':'invalid'}})).status,403);
  });
  await runCase(t,'04 管理房间列表与分页',async()=>{
    const result=await root.request('GET','/admin/rooms?page=1&pageSize=2');assert.equal(result.status,200);assert.equal(result.data.total,3);assert.equal(result.data.items.length,2);
    assert.equal((await root.request('GET','/admin/rooms?page=9')).data.items.length,0);
  });
  await runCase(t,'05 新房间默认关闭，配置每周规律后可预约',async()=>{
    const created=await root.request('POST','/admin/rooms',roomInput());assert.equal(created.status,201);const id=created.data.id;
    const rules=(await root.request('GET',`/admin/rooms/${id}/weekly-openings`)).data;assert.ok(rules.days.every(d=>d.slotIndexes.length===0));
    assert.equal((await a.request('POST','/reservations',input(id))).data.code,'ROOM_CLOSED');
    const change=weekly([]);assert.equal((await commit(root,change,await preview(root,change,id),id)).status,200);assert.ok(await reserve(a,input(id)));
  });
  await runCase(t,'06 修改房间资料并在公共详情中读取',async()=>{
    const result=await root.request('PATCH',`/admin/rooms/${roomA}`,{name:'研讨室改名',location:'教学楼',capacity:9,description:''});assert.equal(result.status,200);
    assert.equal((await a.request('GET',`/rooms/${roomA}`)).data.name,'研讨室改名');assert.equal(result.data.capacity,9);
  });
  await runCase(t,'07 删除空房间及其每周规律',async()=>{
    assert.equal((await root.request('DELETE',`/admin/rooms/${roomC}`)).status,204);
    assert.equal((await a.request('GET',`/rooms/${roomC}`)).status,404);
    assert.equal(Number((await owner.query('SELECT count(*) FROM weekly_openings WHERE room_id=$1',[roomC])).rows[0].count),0);
  });
  await runCase(t,'08 取消后的预约历史继续阻止删除房间',async()=>{
    const reservation=await reserve(a);await a.request('DELETE',`/reservations/${reservation.id}`);
    assert.equal((await root.request('DELETE',`/admin/rooms/${roomA}`)).data.code,'ROOM_HAS_HISTORY');
  });
  await runCase(t,'09 候补历史及已解除封闭继续保留房间',async()=>{
    await owner.query("INSERT INTO waitlist_entries(user_id,room_id,date,slot_index,purpose,attendees,status,reason) VALUES($1,$2,$3,2,'历史夹具',2,'cancelled','USER_CANCELLED')",[b.user.id,roomB,day]);
    assert.equal((await root.request('DELETE',`/admin/rooms/${roomB}`)).data.code,'ROOM_HAS_HISTORY');
    const change=close(),result=await commit(root,change,await preview(root,change,roomC),roomC);assert.equal(result.status,200);
    const release={kind:'closure_delete',closureId:result.data.closureId};assert.equal((await commit(root,release,await preview(root,release,roomC),roomC)).status,200);
    assert.equal((await root.request('DELETE',`/admin/rooms/${roomC}`)).data.code,'ROOM_HAS_HISTORY');
  });
  await runCase(t,'10 降低容量检查未来预约并保持修改原子性',async()=>{
    await reserve(a,{...input(),attendees:6});const changed=await root.request('PATCH',`/admin/rooms/${roomA}`,{capacity:5,name:'容量冲突修改'});
    assert.equal(changed.data.code,'ROOM_CAPACITY_CONFLICT');assert.equal((await a.request('GET',`/rooms/${roomA}`)).data.name,'研讨室A');
  });
  await runCase(t,'11 降低容量检查有效候补人数',async()=>{
    await reserve(a,{...input(),attendees:2});await join(b,{...input(),attendees:6});
    assert.equal((await root.request('PATCH',`/admin/rooms/${roomA}`,{capacity:4})).data.code,'ROOM_CAPACITY_CONFLICT');
  });
  await runCase(t,'12 容量检查保留进行中预约及过期候补事实',async()=>{
    const reservation=await reserve(a,{...input(roomA,1),attendees:6});await join(b,{...input(roomA,1),attendees:6});now=slotTimes(day,1).startsAt;
    assert.equal((await root.request('PATCH',`/admin/rooms/${roomA}`,{capacity:2})).status,200);
    assert.equal((await owner.query('SELECT status,attendees FROM reservations WHERE id=$1',[reservation.id])).rows[0].attendees,6);
  });
  await runCase(t,'13 每周规律要求完整七日并规范化顺序',async()=>{
    const bad=weekly([]);bad.days[6].weekday=1;assert.equal((await root.request('POST',previewPath(roomA),bad)).status,400);
    const change=weekly([]);change.days.reverse();change.days[0].slotIndexes.reverse();
    assert.equal((await commit(root,change,await preview(root,change))).status,200);
    const result=(await root.request('GET',`/admin/rooms/${roomA}/weekly-openings`)).data;
    assert.deepEqual(result.days.map(d=>d.weekday),[1,2,3,4,5,6,7]);assert.deepEqual(result.days[6].slotIndexes,[1,2,3,4,5,6]);
  });
  await runCase(t,'14 影响预览只读且操作标志为受限状态',async()=>{
    const reservation=await reserve(root);const waiting=await join(b);const result=await preview(root);
    assert.equal(result.affectedReservations[0].id,reservation.id);assert.equal(result.affectedReservations[0].canCancel,false);assert.equal(result.affectedReservations[0].canEdit,false);
    assert.equal(result.affectedWaitlists[0].id,waiting.id);assert.equal(result.affectedWaitlists[0].canLeave,false);
    assert.equal(Number((await owner.query('SELECT count(*) FROM closures')).rows[0].count),0);assert.equal(Number((await owner.query('SELECT count(*) FROM notifications')).rows[0].count),0);
    assert.equal((await owner.query('SELECT availability_revision FROM rooms WHERE id=$1',[roomA])).rows[0].availability_revision,1);
  });
  await runCase(t,'15 封闭同时取消预约并结束两条候补，写入三条通知',async()=>{
    const reservation=await reserve(a);await join(b);await join(c);const change=close();const result=await commit(root,change,await preview(root));
    assert.equal(result.status,200);assert.equal(result.data.cancelledReservationCount,1);assert.equal(result.data.endedWaitlistCount,2);assert.equal(result.data.notificationCount,3);assert.equal(result.data.availabilityRevision,2);
    assert.equal((await owner.query('SELECT cancellation_reason FROM reservations WHERE id=$1',[reservation.id])).rows[0].cancellation_reason,'ROOM_CLOSED');
    assert.equal((await b.request('GET','/me/waitlists?scope=history')).data.items[0].status,'cancelled');
    assert.equal((await b.request('GET','/me/state')).data.notifications[0].type,'WAITLIST_ENDED');
    assert.equal((await a.request('GET',`/schedule?date=${day}`)).data.items[0].cells[1].closedReason,'设备维护');
  });
  await runCase(t,'16 每周变更只处理关闭节次的未来申请',async()=>{
    await reserve(a);await reserve(a,input(roomA,3));await reserve(a,input(roomA,2,'2030-01-08'));await join(b);await join(b,input(roomA,2,'2030-01-08'));
    const change=weekly(),result=await commit(root,change,await preview(root,change));assert.equal(result.status,200);
    assert.equal(result.data.cancelledReservationCount,1);assert.equal(result.data.endedWaitlistCount,1);assert.equal(result.data.notificationCount,2);assert.equal(result.data.closureId,null);
    assert.equal((await a.request('GET','/me/reservations')).data.total,2);assert.equal((await b.request('GET','/me/waitlists')).data.total,1);
    assert.equal((await a.request('GET','/me/reservations?scope=history')).data.items[0].cancellationReason,'WEEKLY_RULE_CHANGED');
  });
  await runCase(t,'17 解除封闭恢复规律并保留原申请终态',async()=>{
    const reservation=await reserve(a);await join(b);const change=close(),closed=await commit(root,change,await preview(root));
    const release={kind:'closure_delete',closureId:closed.data.closureId},pre=await preview(root,release);assert.equal(pre.affectedReservations.length,0);
    const released=await commit(root,release,pre);assert.equal(released.status,200);assert.equal(released.data.notificationCount,0);assert.equal(released.data.availabilityRevision,3);
    const closure=(await root.request('GET',`/admin/rooms/${roomA}/closures`)).data.items[0];assert.equal(closure.status,'released');assert.ok(closure.releasedAt);
    assert.equal((await owner.query('SELECT status FROM reservations WHERE id=$1',[reservation.id])).rows[0].status,'cancelled');assert.ok(await reserve(c));
  });
  await runCase(t,'18 相交封闭及重复解除得到业务冲突',async()=>{
    const change=close([2,3]),created=await commit(root,change,await preview(root,change));
    assert.equal((await root.request('POST',previewPath(roomA),close([3,4]))).data.code,'CLOSURE_CONFLICT');
    assert.equal((await root.request('POST',previewPath(roomA),close([4]))).status,200);
    const release={kind:'closure_delete',closureId:created.data.closureId};await commit(root,release,await preview(root,release));
    assert.equal((await root.request('POST',previewPath(roomA),release)).data.code,'CLOSURE_CONFLICT');
    assert.equal((await root.request('POST',previewPath(roomB),release)).status,404);
  });
  await runCase(t,'19 预览绑定管理员与房间并检查签名',async()=>{
    const pre=await preview(root);await stale(await commit(root2,close(),pre));await stale(await commit(root,close(),pre,roomB));
    const parts=pre.previewToken.split('.');parts[1]=(parts[1][0]==='A'?'B':'A')+parts[1].slice(1);
    await stale(await commit(root,close(),{previewToken:parts.join('.')}));await stale(await commit(root,close(),{previewToken:'x'.repeat(40)}));
  });
  await runCase(t,'20 预览绑定变更内容并接受等价节次排序',async()=>{
    const change=close([3,2]),pre=await preview(root,change);await stale(await commit(root,{...change,reason:'更改原因'},pre));
    assert.equal((await commit(root,close([2,3]),pre)).status,200);
  });
  await runCase(t,'21 预览恰好十分钟过期，截止前一毫秒可提交',async()=>{
    const pre=await preview(root);now=new Date(now.getTime()+600000);await stale(await commit(root,close(),pre));
    assert.equal(Number((await owner.query('SELECT count(*) FROM closures')).rows[0].count),0);
    const fresh=await preview(root);now=new Date(now.getTime()+599999);assert.equal((await commit(root,close(),fresh)).status,200);
  });
  await runCase(t,'22 配置版本变化使其他预览过时',async()=>{
    const old=await preview(root),another=close([3]);assert.equal((await commit(root,another,await preview(root,another))).status,200);
    await stale(await commit(root,close(),old));assert.equal(Number((await owner.query('SELECT count(*) FROM closures')).rows[0].count),1);
  });
  await runCase(t,'23 预览后新增预约需要重新确认',async()=>{
    const pre=await preview(root);const reservation=await reserve(a);await stale(await commit(root,close(),pre));
    assert.equal((await owner.query('SELECT status FROM reservations WHERE id=$1',[reservation.id])).rows[0].status,'confirmed');
  });
  await runCase(t,'24 同一时刻修改用途及主动取消均使预览过时',async()=>{
    const reservation=await reserve(a);const pre=await preview(root);await a.request('PATCH',`/reservations/${reservation.id}`,{purpose:'修改后的用途'});
    await stale(await commit(root,close(),pre));const again=await preview(root);await a.request('DELETE',`/reservations/${reservation.id}`);await stale(await commit(root,close(),again));
  });
  await runCase(t,'25 入队及退出改变影响清单',async()=>{
    await reserve(a);const pre=await preview(root);const waiting=await join(b);await stale(await commit(root,close(),pre));
    const again=await preview(root);await b.request('DELETE',`/waitlists/${waiting.id}`);await stale(await commit(root,close(),again));
  });
  await runCase(t,'26 时间边界经过后重算预览，保留进行中事实',async()=>{
    const reservation=await reserve(a,input(roomA,1));await join(b,input(roomA,1));const change=weekly([1]);
    now=new Date(slotTimes(day,1).waitlistClosesAt.getTime()-1);const pre=await preview(root,change);now=slotTimes(day,1).waitlistClosesAt;await stale(await commit(root,change,pre));
    now=new Date(slotTimes(day,1).startsAt.getTime()-1);const later=await preview(root,change);now=slotTimes(day,1).startsAt;await stale(await commit(root,change,later));
    const current=await commit(root,change,await preview(root,change));assert.equal(current.status,200);assert.equal(current.data.cancelledReservationCount,0);
    assert.equal((await owner.query('SELECT status FROM reservations WHERE id=$1',[reservation.id])).rows[0].status,'confirmed');
  });
  await runCase(t,'27 房间资料或容量变化使预览过时',async()=>{
    const pre=await preview(root);await root.request('PATCH',`/admin/rooms/${roomA}`,{capacity:9,name:'修改房间'});await stale(await commit(root,close(),pre));
  });
  await runCase(t,'28 预览绑定数据库微秒精度的更新时间',async()=>{
    const reservation=await reserve(a),pre=await preview(root);
    await owner.query("UPDATE reservations SET updated_at=updated_at+interval '1 microsecond' WHERE id=$1",[reservation.id]);await stale(await commit(root,close(),pre));
  });
  await runCase(t,'29 二百条候补的预览令牌有界且通知批量原子提交',async()=>{
    await reserve(a);
    const hash=(await owner.query('SELECT password_hash FROM users WHERE id=$1',[a.user.id])).rows[0].password_hash;
    await owner.query(`WITH inserted AS (INSERT INTO users(username,display_name,password_hash)
      SELECT 'bulk_l3_'||i,'批量夹具'||i,$1 FROM generate_series(1,200)i RETURNING id)
      INSERT INTO waitlist_entries(user_id,room_id,date,slot_index,purpose,attendees)
      SELECT id,$2,$3,2,'批量候补夹具',2 FROM inserted`,[hash,roomA,day]);
    try{const pre=await preview(root);assert.equal(pre.affectedWaitlists.length,200);assert.ok(pre.previewToken.length<4096);
      const result=await commit(root,close(),pre);assert.equal(result.status,200);assert.equal(result.data.notificationCount,201);assert.equal(result.data.endedWaitlistCount,200);
      logs.push({event:'bulk_preview_commit',waiting:200,tokenLength:pre.previewToken.length});
    }finally{await owner.query('TRUNCATE rooms RESTART IDENTITY CASCADE');await owner.query("DELETE FROM users WHERE username LIKE 'bulk_l3_%'");}
  });
  await runCase(t,'30 通知写入故障时配置及申请整批回滚',async()=>{
    const reservation=await reserve(a),waiting=await join(b),pre=await preview(root);
    await owner.query(`CREATE FUNCTION fail_l3_notification() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'controlled admin notification failure'; END $$`);
    await owner.query('CREATE TRIGGER fail_l3_notification BEFORE INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION fail_l3_notification()');
    try{assert.equal((await commit(root,close(),pre)).status,500);assert.equal(Number((await owner.query('SELECT count(*) FROM closures')).rows[0].count),0);
      assert.equal((await owner.query('SELECT status FROM reservations WHERE id=$1',[reservation.id])).rows[0].status,'confirmed');
      assert.equal((await owner.query('SELECT status FROM waitlist_entries WHERE id=$1',[waiting.id])).rows[0].status,'waiting');
      assert.equal((await owner.query('SELECT availability_revision FROM rooms WHERE id=$1',[roomA])).rows[0].availability_revision,1);
    }finally{await owner.query('DROP TRIGGER fail_l3_notification ON notifications');await owner.query('DROP FUNCTION fail_l3_notification()');}
    assert.equal((await commit(root,close(),pre)).status,200);
  });
  await runCase(t,'31 管理操作更新用户日程及个人快照的ETag',async()=>{
    await reserve(a);await join(b);const state=await b.request('GET','/me/state'),schedule=await a.request('GET',`/schedule?date=${day}`);
    await commit(root,close(),await preview(root));
    assert.equal((await b.request('GET','/me/state',undefined,{headers:{'If-None-Match':state.headers.get('etag')}})).status,200);
    assert.equal((await a.request('GET',`/schedule?date=${day}`,undefined,{headers:{'If-None-Match':schedule.headers.get('etag')}})).status,200);
  });
  await runCase(t,'32 临时封闭提交与新预约竞争，八批每批两请求',async()=>{
    for(let round=0;round<8;round++){await reset();const pre=await preview(root);const [adminResult,userResult]=await Promise.all([
      commit(root,close(),pre,roomA,{phase:'race'}),a.request('POST','/reservations',input(),{phase:'race'})]);
      assert.ok([200,409,503].includes(adminResult.status));assert.ok([201,409,503].includes(userResult.status));
      assert.equal(adminResult.status===200&&userResult.status===201,false);
      const row=(await owner.query("SELECT count(*) FROM reservations WHERE room_id=$1 AND status='confirmed'",[roomA])).rows[0];
      if(adminResult.status===200)assert.equal(Number(row.count),0);if(userResult.status===201)assert.equal(adminResult.data.code,'PREVIEW_STALE');
      logs.push({event:'closure_booking_race',round,adminStatus:adminResult.status,userStatus:userResult.status});
    }
  });
  await runCase(t,'33 每周规律提交与新预约竞争，八批每批两请求',async()=>{
    for(let round=0;round<8;round++){await reset();const change=weekly(),pre=await preview(root,change);const [adminResult,userResult]=await Promise.all([
      commit(root,change,pre,roomA,{phase:'race'}),a.request('POST','/reservations',input(),{phase:'race'})]);
      assert.ok([200,409,503].includes(adminResult.status));assert.ok([201,409,503].includes(userResult.status));assert.equal(adminResult.status===200&&userResult.status===201,false);
      if(adminResult.status===200)assert.equal(Number((await owner.query("SELECT count(*) FROM reservations WHERE status='confirmed'")).rows[0].count),0);
      logs.push({event:'weekly_booking_race',round,adminStatus:adminResult.status,userStatus:userResult.status});
    }
  });
  await runCase(t,'34 降低容量与新预约竞争，八批每批两请求',async()=>{
    for(let round=0;round<8;round++){await reset();const results=await Promise.all([
      root.request('PATCH',`/admin/rooms/${roomA}`,{capacity:3},{phase:'race'}),a.request('POST','/reservations',{...input(),attendees:6},{phase:'race'})]);
      assert.ok([200,409,503].includes(results[0].status));assert.ok([201,400,409,503].includes(results[1].status));
      assert.equal(Number((await owner.query("SELECT count(*) FROM reservations r JOIN rooms rm ON rm.id=r.room_id WHERE r.status='confirmed' AND r.attendees>rm.capacity")).rows[0].count),0);
      logs.push({event:'capacity_booking_race',round,adminStatus:results[0].status,userStatus:results[1].status});
    }
  });
  await runCase(t,'35 删除空房间与新预约竞争，八批每批两请求',async()=>{
    for(let round=0;round<8;round++){await reset();const results=await Promise.all([
      root.request('DELETE',`/admin/rooms/${roomA}`,undefined,{phase:'race'}),a.request('POST','/reservations',input(),{phase:'race'})]);
      assert.ok([204,409,503].includes(results[0].status),JSON.stringify(results[0].data));assert.ok([201,404,409,503].includes(results[1].status),JSON.stringify(results[1].data));
      assert.equal(results[0].status===204&&results[1].status===201,false);
      logs.push({event:'delete_booking_race',round,adminStatus:results[0].status,userStatus:results[1].status});
    }
  });
  await runCase(t,'36 两管理员并发提交及同一预览重复提交各生效一次',async()=>{
    for(let round=0;round<5;round++){await reset();const p1=await preview(root),p2=await preview(root2);const results=await Promise.all([commit(root,close(),p1,roomA,{phase:'race'}),commit(root2,close(),p2,roomA,{phase:'race'})]);
      assert.equal(results.filter(r=>r.status===200).length,1);assert.ok(results.every(r=>[200,409,503].includes(r.status)));assert.equal(Number((await owner.query('SELECT count(*) FROM closures')).rows[0].count),1);}
    await reset();await reserve(a);await join(b);const pre=await preview(root);const results=await Promise.all(Array.from({length:8},()=>commit(root,close(),pre,roomA,{phase:'race'})));
    assert.equal(results.filter(r=>r.status===200).length,1);assert.equal(Number((await owner.query('SELECT count(*) FROM notifications')).rows[0].count),2);
  });
  await runCase(t,'37 Node进程重启后原预览仍可验证并提交',async()=>{
    const file=fileURLToPath(new URL('../src/server.js',import.meta.url)),port=31993;
    async function start(){const child=spawn(process.execPath,[file],{windowsHide:true,env:{...process.env,PORT:String(port)},stdio:['ignore','pipe','pipe']});let output='';
      await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{child.kill();reject(new Error('子进程启动超时'));},30000);child.stdout.on('data',chunk=>{output+=chunk;if(output.includes('"event":"listening"')){clearTimeout(timer);resolve();}});child.once('error',error=>{clearTimeout(timer);reject(error);});child.once('exit',code=>{clearTimeout(timer);reject(new Error(`子进程退出:${code}`));});});return child;}
    let child=await start();const admin=clientFor(`http://127.0.0.1:${port}/api`),aa=clientFor(`http://127.0.0.1:${port}/api`),bb=clientFor(`http://127.0.0.1:${port}/api`);
    Object.assign(admin,{cookie:root.cookie,token:root.token});Object.assign(aa,{cookie:a.cookie,token:a.token});Object.assign(bb,{cookie:b.cookie,token:b.token});
    try{const tomorrow=dateOffset(localDate(new Date()),1),change=close([2],tomorrow);await reserve(aa,input(roomA,2,tomorrow));await join(bb,input(roomA,2,tomorrow));const pre=await preview(admin,change);
      child.kill();await once(child,'exit');child=await start();const result=await commit(admin,change,pre);assert.equal(result.status,200);assert.equal(result.data.notificationCount,2);
      assert.equal((await bb.request('GET','/me/state')).data.notifications[0].type,'WAITLIST_ENDED');logs.push({event:'process_restart_preview',passed:true});
    }finally{child.kill();await once(child,'exit');}
  });
  await runCase(t,'38 管理请求字段、日期及节次格式校验',async()=>{
    for(const body of [{...roomInput(),capacity:'6'},{...roomInput(),name:' '},{...roomInput(),capacity:0},{...roomInput(),unexpected:true}])assert.equal((await root.request('POST','/admin/rooms',body)).status,400);
    assert.equal((await root.request('PATCH',`/admin/rooms/${roomA}`,{})).status,400);assert.equal((await root.request('PATCH',`/admin/rooms/${randomUUID()}`,{capacity:4})).status,404);
    assert.equal((await root.request('POST',previewPath(roomA),close([2,2]))).status,400);assert.equal((await root.request('POST',previewPath(roomA),close([2],'2030-02-30'))).status,400);
    assert.equal((await root.request('POST',previewPath(roomA),{...close(),reason:' '})).status,400);
    now=slotTimes(day,2).startsAt;assert.equal((await root.request('POST',previewPath(roomA),close())).data.code,'SLOT_STARTED');
  });
  const unexpected=logs.filter(r=>r.event==='internal_error'&&r.case!=='30 通知写入故障时配置及申请整批回滚');assert.equal(unexpected.length,0,JSON.stringify(unexpected));
 }finally{
  if(listener){listener.closeIdleConnections();await new Promise(resolve=>listener.close(resolve));}if(backend)await backend.close();
  const environment=(await owner.query('SELECT version(),current_database() AS database')).rows[0];await owner.end();
  const hashes={};for(const folder of ['src','../database','test'])for(const name of (await readdir(new URL(`../${folder}/`, import.meta.url), { withFileTypes: true })).filter(entry => entry.isFile()).map(entry => entry.name))hashes[`${folder}/${name}`]=createHash('sha256').update(await readFile(new URL(`../${folder}/${name}`,import.meta.url))).digest('hex');
  hashes['openapi.yaml']=createHash('sha256').update(await readFile(new URL('../../openapi.yaml',import.meta.url))).digest('hex');
  const dir=fileURLToPath(new URL('../evidence/第三层/',import.meta.url));await mkdir(dir,{recursive:true});
  await writeFile(`${dir}${batch}.json`,JSON.stringify({batch,environment:{node:process.version,platform:process.platform,dependencyPath:await realpath(new URL('../node_modules/',import.meta.url)),...environment},sourceHashes:hashes,
    scope:'管理接口真实HTTP及PostgreSQL测试；权限及数据边界使用测试账号，故障与微秒更新时间由夹具构造，重启用例使用真实服务器时间',cases,requests,logs},null,2));
 }
});
