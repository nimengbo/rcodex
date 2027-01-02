import { addWave, beginDelivery } from "./botgroup/botgroup-task-ledger.js";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import test from "node:test";
import assert from "node:assert/strict";
import { sealOptions, parseClick, policyStamp, verifyTarget } from "./botgroup/botgroup-review-decision.js";
import type { BotGroupConfig } from "./botgroup/botgroup-types.js";
import type { PersistedTaskRecord } from "./botgroup/botgroup-task-ledger.js";
import type { WorkReview } from "./botgroup/botgroup-work-review.js";
test("T09–11 结构化单目标，禁止推断、越权、复合意图",()=>{
  const members=["a","b","c"].map(botId=>({botId,handle:botId}));
  const ctx={botId:"b",members,allowedTargetBotIds:new Set(["c"]),allowDirect:true} as never;
  const action={optionIndex:0,kind:"delegate",to:"c",task:"提交校样"};
  const labels=["立即交给 c","继续修改"];
  assert.equal(sealOptions(ctx,labels,undefined)[0]?.to,undefined);
  assert.equal(sealOptions(ctx,labels,[action])[0]?.to,"c");
  for(const bad of [[action,action],[{...action,to:"a"}],[{...action,to:"b"}],[{...action,task:"x".repeat(2001)}]]) {
    assert.throws(()=>sealOptions(ctx,labels,bad));
  }
  const click={replyToAskSeq:1,replyToAskId:"a",optionId:"b",reviewRevision:1,clientRequestId:"r",content:"确认"};
  for(const bad of [{senderName:"管理员"},{deliveryMode:"queue"},{task:"追加"},{to:"a"},{attachments:["x"]},{reviewRevision:undefined},{replyToAskId:""}]) {
    assert.throws(()=>parseClick({...click,...bad}));
  }
  assert.equal(parseClick({content:"立即交给 c"}),undefined);
});

import { mkdtemp,rm } from "node:fs/promises";
import {resolve} from "node:path";
import {tmpdir} from "node:os";
import {BotGroupService} from "./botgroup/botgroup-service.js";
import {BotGroupStore} from "./botgroup/botgroup-store.js";
import {TaskBotStore} from "./taskbot-store.js";
import {actionMcpServers,BotGroupActionToolPolicy} from "./botgroup/botgroup-action-tool-policy.js";
import {BotGroupActionToolRouteService} from "./botgroup/botgroup-action-tool-route.js";
import {handleBotGroupRoute} from "./botgroup/botgroup-route.js";

for(const fault of ["正常","默认启用","撤卡","发卡中断","非直达","非直达再发卡","非直达中断","写决定后","消息后","占位中断","入队前","旧客户端","修订","在途修订","忙碌排队","排队取消","排队停用"]) test("T02 T08 T09 T10 T15 T16 T22 受控交棒与恢复 "+fault,async t=>{
  const dir=await mkdtemp(resolve(tmpdir(), "rcodex-review-"));
  const store=new BotGroupStore(dir);
  const taskBotStore=new TaskBotStore(dir);
  await store.ensureRoot();
  await taskBotStore.ensureRoot();
  const members=["editor","translator","proof"].map((handle,i)=>({handle,botId:handle,isLead:i===0}));
  for(const m of members) await taskBotStore.createBot({id:m.botId,name:m.handle,provider:"codex",workspacePath:dir});
  const policy=new BotGroupActionToolPolicy({internalUrl:"http://localhost"});
  const tool=new BotGroupActionToolRouteService(policy);
  const calls:string[]=[];
  const results:unknown[]=[];
  const sessions=new Map();
  const queue=fault.includes("排队");
  const busy=fault==="在途修订";
  const amend=busy || fault==="修订";
  let release!:()=>void;
  const blocked=new Promise<void>(resolve=>{release=resolve;});
  const options={store,taskBotStore,botGroupActionToolPolicy:policy,
    ...(busy?{providers:{list:()=>[],get:(id:string)=>({id,type:"openai-compatible",enabled:true,
      baseUrl:"http://127.0.0.1:9999/v1",apiKey:"test"} as never)},
      fetchImpl:async()=>Response.json({choices:[{message:{content:JSON.stringify({
        claims:[{botId:"editor",note:"补充"}],continueTaskRootSeq:1,handoffs:[],
      })}}]})}:{}),sessions:{
    async startSession({prompt}:{prompt:string}){
      calls.push(prompt);
      const id="s"+calls.length;
      if(queue && id==="s3") await blocked;
      if(calls.length<(amend?5:fault==="非直达再发卡"?4:3)){
        const turnId=prompt.match(/turnId=([a-f0-9-]+)/)?.[1];
        const token=actionMcpServers(id).rcodex_botgroup!.env.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!;
        const first=calls.length===1 || (amend && calls.length===3);
        const workId=prompt.match(/"workId":"([^"]+)"/)?.[1];
        const args=first?{handoffs:[{to:"translator",task:calls.length===3?"追加色板":"译稿",review:calls.length===3?{mode:"amend",workId,baseRevision:1}:{mode:"new",title:"终审"}}]}:{
          question:"译稿确认？",options:["交付","修改"],review:{workId,revision:calls.length===4?2:1,purpose:"final"},
          nextActions:[{optionIndex:0,kind:"delegate",to:"proof",task:"仅校对译稿"}]};
        const res=await tool.handleDurable({socket:{remoteAddress:"::1"},headers:{authorization:"Bearer "+token}} as never,
          {sessionId:id,operation:first?"botgroup_delegate":"botgroup_ask_user",arguments:{...args,turnId}});
        results.push(res.body);
        if(busy && id==="s2") await blocked;
      }
      const now=new Date().toISOString();
      const session={id,status:"completed",provider:"codex",createdAt:now,updatedAt:now,events:[],approvals:[]};
      sessions.set(id,session);
      return session;
    },
    getSessionById:(id:string)=>sessions.get(id),waitForSessionTerminal:async(id:string)=>sessions.get(id),
    listRecentSessionEvents:(id:string)=>[{seq:1,message:{type:"session-output",sessionId:id,payload:{
      eventType:"item/completed",jsonPayload:{item:{type:"agentMessage",phase:"final_answer",text:"已处理"}}}}}],
    onSessionEvent:()=>()=>{},interruptSession:async()=>undefined,
  } as never};
  let service=new BotGroupService(options);
  t.after(async()=>{service.dispose();
    await rm(dir,{recursive:true,force:true,maxRetries:4});});
  const g=await service.createGroup({name:"回放",worktreeMode:"direct",members,workspacePath:dir,orchestration:{taskIsolationMode:"enforced",...(busy?{autoRouteProviderConfigId:"p",autoRouteModel:"mini"}:{})}});
  let failedAppend=false;
  if(fault==="发卡中断"){
    const append=fs.appendFile.bind(fs);
    t.mock.method(fs,"appendFile",async (...args:Parameters<typeof fs.appendFile>)=>{
      if(typeof args[1]==="string" && args[1].includes('"askUser":true') && args[1].includes('"review":')){
        failedAppend=true;
        throw Object.assign(new Error("模拟消息文件写入失败"),{code:"ENOSPC"});
      }
      return append(...args);
    });
  }
  await service.sendGroupMessage(g.id,{content:"@editor 整理"});
  if(busy){
    const waitUntil=async(condition:()=>Promise<boolean>)=>{
      for(let i=0;i<150;i++){
        if(await condition()) return;
        await new Promise(r=>setTimeout(r,20));
      }
      assert.fail(JSON.stringify({count:calls.length,results}));
    };
    try{
      await waitUntil(async()=>results.length===2);
      await service["taskBoardStore"].syncGroupNow(g.id);
      await service.sendGroupMessage(g.id,{content:"上一条译稿还要补上色板"});
      await waitUntil(async()=>Object.values((await service.ledger(g.id).read()).tasks)[0]?.reviews?.[0]?.revision===2);
    } finally { release(); }
  }
  await service.waitForIdle();

  if(fault==="发卡中断"){
    assert.ok(failedAppend);
    service.dispose();
    service=new BotGroupService(options);
    await service.initializeLedger(g.id);
    const task=Object.values((await service.ledger(g.id).read()).tasks)[0]!;
    assert.deepEqual(task.pendingAskSeqs,[]);
    assert.ok(task.reviews?.[0]);
    assert.equal(task.reviews[0].ask,undefined);
    return;
  }
  let ask=(await store.getMessageIndex(g.id)).pendingAsks?.[0];
  assert.ok(ask?.review?.enabled,JSON.stringify({count:calls.length,results,ask}));
  assert.equal(calls.length,busy?4:2);
  if(busy){
    assert.equal(ask.review.revision,2);
    assert.equal((await store.queryMessages(g.id,{limit:20})).messages.filter(m=>m.meta?.askUser).length,1);
  }
  if(fault==="修订"){
    const old=ask;
    await service.sendGroupMessage(g.id,{content:"@editor 继续推进 #1"});
    await service.waitForIdle();
    ask=(await store.getMessageIndex(g.id)).pendingAsks?.[0];
    assert.equal(ask?.review?.revision,2,JSON.stringify({results,count:calls.length}));
    assert.match(calls[3]!,/追加色板/);
    assert.match(calls[3]!,/译稿/);
    await assert.rejects(service.sendGroupMessage(g.id,{content:"交付",replyToAskSeq:old.seq}),{statusCode:409});
  }
  const body={content:"交付",replyToAskSeq:ask.seq,replyToAskId:ask.messageId,
    reviewRevision:ask.review.revision,optionId:ask.review.options[0]!.optionId,clientRequestId:"r1"};
  const send=(patch={})=>handleBotGroupRoute({method:"POST",pathname:"/botgroups/"+g.id+"/messages",authorized:true,
    searchParams:new URLSearchParams(),readBody:async()=>({...body,...patch})},service);
  if(fault==="默认启用"){
    const timeline=await service.getTimeline(g.id);
    assert.equal(timeline.messages.find(m=>m.seq===ask!.seq)?.meta?.review?.enabled,true);
    assert.equal(timeline.group.stats.pendingAsks[0]?.review?.enabled,true);
    assert.equal((await service.listPendingAsks()).items[0]?.review?.enabled,true);
    await store.updateGroup(g.id,{orchestration:{...g.orchestration,autonomousEnabled:false}});
    assert.equal((await send())?.status,409);
    assert.equal(calls.length,2);
    return;
  }
  if(fault==="撤卡"){
    const ledger=service.ledger(g.id);
    await ledger.write(f=>{
      const task=Object.values(f.tasks)[0]!;
      task.pendingAskSeqs=[];
      delete task.reviews![0]!.ask;
    });
    assert.equal((await service.listPendingAsks()).totalCount,0);
    assert.equal((await service.getTimeline(g.id)).group.stats.pendingAskCount,0);
    return;
  }
  if(fault.startsWith("非直达")){
    const modify={content:"修改",optionId:ask.review.options[1]!.optionId};
    if(fault==="非直达中断"){
      const append=store.appendMessage.bind(store);
      store.appendMessage=async(id,input,now)=>{
        const before=input.beforeAppend;
        if(before) input.beforeAppend=async msg=>{await before(msg);throw Error("模拟批准消息中断");};
        return append(id,input,now);
      };
      await send(modify).catch(()=>undefined);
      const timeline=await service.getTimeline(g.id);
      assert.equal(timeline.messages.find(m=>m.seq===ask!.seq)?.meta?.askUserStatus,"resolved");
      assert.equal((await service.listPendingAsks()).totalCount,0);
      store.appendMessage=append;
      service.dispose();
      service=new BotGroupService(options);
      await service.initializeLedger(g.id);
    }
    const first=await send(modify);
    assert.equal(first?.status,200);
    await service.waitForIdle();
    const retry=await send(modify);
    assert.equal(retry?.status,200);
    const decisionId=(first?.body as {decisionId:string}).decisionId;
    assert.ok(decisionId);
    assert.equal((retry?.body as {decisionId:string}).decisionId,decisionId);
    if(fault==="非直达再发卡"){
      const fresh=(await store.getMessageIndex(g.id)).pendingAsks?.[0];
      assert.ok(fresh?.review?.enabled);
      assert.notEqual(fresh.messageId,ask.messageId);
      const conflict=await send({replyToAskSeq:fresh.seq,replyToAskId:fresh.messageId,optionId:fresh.review.options[0]!.optionId});
      assert.equal(conflict?.status,409);
    }
    assert.equal((await send())?.status,409);
    const task=Object.values((await service.ledger(g.id).read()).tasks)[0]!;
    assert.deepEqual(task.intents.map(i=>i.targetBotId),["editor","translator","translator"]);
    assert.equal(calls.length,3);
    return;
  }
  assert.equal((await send({content:"交付，并发布"}))?.status,400);
  assert.equal((await send({optionId:"fake"}))?.status,400);
  if(fault==="旧客户端"){
    await service.sendGroupMessage(g.id,{replyToAskId:ask.messageId,replyToAskSeq:ask.seq,content:"交付"});
    await service.waitForIdle();
    const task=Object.values((await service.ledger(g.id).read()).tasks)[0]!;
    assert.deepEqual(task.intents.map(i=>i.targetBotId),["editor","translator","translator"]);
    return;
  }
  if(queue){
    try {
      await service.sendGroupMessage(g.id,{content:"@proof 独立事项"});
      for(let i=0;i<100 && calls.length<3;i++) await new Promise(r=>setTimeout(r,20));
      assert.equal(calls.length,3);
      for(let i=0;i<3;i++) {
        assert.equal((await send())?.status,200);
        const timeline=await service.getTimeline(g.id);
        assert.equal(timeline.messages.find(m=>m.meta?.decisionId)?.meta?.receiptState,"queued");
      }
      if(fault==="排队取消") await service.interruptGroup(g.id);
      if(fault==="排队停用") await store.updateGroup(g.id,{orchestration:{...g.orchestration,autonomousEnabled:false}});
    } finally { release(); }
    await service.waitForIdle();
    const first=Object.values((await service.ledger(g.id).read()).tasks)[0]!;
    assert.equal(first.intents.length,3);
    assert.equal(calls.length,fault==="忙碌排队"?4:3);
    assert.equal(first.intents.at(-1)?.status,fault==="忙碌排队"?"completed":fault==="排队取消"?"cancelled":"failed");
    return;
  }
  if(fault!=="正常" && !amend){
    const append=store.appendMessage.bind(store);
    const settle=store.settlePendingAsk.bind(store);
    if(fault==="入队前" || fault==="占位中断") store.settlePendingAsk=async(...args)=>{
      await settle(...args);throw Error("模拟中断");
    };
    else store.appendMessage=async(id,input,now)=>{
      if(fault==="写决定后" && input.beforeAppend){
        const before=input.beforeAppend;
        input.beforeAppend=async msg=>{await before(msg);throw Error("模拟中断");};
      }
      const msg=await append(id,input,now);
      if(input.beforeAppend) throw Error("模拟中断");
      return msg;
    };
    await send().catch(()=>undefined);
    assert.equal(calls.length,2);
    assert.equal(Object.values((await service.ledger(g.id).read()).tasks)[0]!.intents.length,3);
    store.appendMessage=append;
    store.settlePendingAsk=settle;
    if(fault==="占位中断"){
      const ledger=service.ledger(g.id);
      const task=Object.values((await ledger.read()).tasks)[0]!;
      const i=task.intents.at(-1)!;
      await beginDelivery(ledger,task.identity.taskId,i.waveKey,i.targetBotId,i.intentId,false,i.hop);
      assert.equal((await ledger.getTask(task.identity.taskId))?.intents.at(-1)?.status,"dispatched");
    }
    service.dispose();
    service=new BotGroupService(options);
    await service.initializeLedger(g.id);
    await service.waitForIdle();
  }
  if(fault==="占位中断"){
    assert.equal((await send())?.status,200);
    await service.waitForIdle();
    const task=Object.values((await service.ledger(g.id).read()).tasks)[0]!;
    assert.equal(task.intents.at(-1)?.status,"uncertain");
    assert.equal(task.status,"interrupted_by_restart");
    assert.equal(task.intents.length,3);
    assert.equal(calls.length,2);
    return;
  }
  const keyed = fault === "正常" ? { clientMessageId: "review-0001" } : {};
  const answers=await Promise.all([send(keyed),send({clientRequestId:"r2"})]);
  assert.deepEqual(answers.map(a=>a?.status),[200,200],JSON.stringify(answers));
  await service.waitForIdle();
  if (fault === "正常") {
    const replay = await send(keyed);
    assert.equal(replay?.status, 200);
    assert.equal((replay?.body as {deduped:boolean}).deduped, true);
    assert.equal((replay?.body as {decisionId:string}).decisionId, (answers[0]?.body as {decisionId:string}).decisionId);
    assert.equal((replay?.body as {userMessage:{meta:{clientMessageId:string}}}).userMessage.meta.clientMessageId, "review-0001");
    assert.equal((await send({...keyed, optionId:"other"}))?.status, 409);
  }
  assert.equal(calls.length,amend?5:3);
  assert.equal((await store.queryMessages(g.id,{limit:20})).messages.filter(m=>m.meta?.decisionId).length,1);
  assert.match(calls.at(-1)!,/仅校对译稿/);
  assert.equal((await send({content:"修改",optionId:ask.review.options[1]!.optionId}))?.status,409);
  const tasks=Object.values((await service.ledger(g.id).read()).tasks);
  assert.deepEqual(tasks[0]!.intents.slice(-3).map(i=>i.targetBotId),members.map(m=>m.botId));
  assert.ok(tasks[0]!.intents.at(-1)?.accepted);
  const timeline=await service.getTimeline(g.id);
  assert.equal(timeline.messages.find(m=>m.meta?.decisionId)?.meta?.receiptState,"completed");
  assert.equal((await store.getMessageIndex(g.id)).pendingAsks?.length??0,0);
});

test("v2 policyStamp 仅绑定主体权限并兼容历史无前缀 stamp", () => {
  const baseMembers: BotGroupConfig["members"] = [
    { botId: "author", isLead: true, handle: "author", focus: "", capabilities: ["orchestrate.delegate"] },
    { botId: "owner", isLead: false, handle: "owner", focus: "", capabilities: ["approval.request", "orchestrate.delegate"] },
    { botId: "proof", isLead: false, handle: "proof", focus: "", capabilities: ["code.read"] },
    { botId: "extra", isLead: false, handle: "extra", focus: "旁听", capabilities: [] },
  ];
  const makeGroup = (patch: Partial<BotGroupConfig> = {}): BotGroupConfig => ({
    id: "g1",
    name: "测试群",
    enabled: true,
    workspacePath: "/tmp/ws",
    capabilityPolicyMode: "enforced",
    members: baseMembers,
    orchestration: { autonomousEnabled: true, maxAutonomousHops: 4, taskIsolationMode: "enforced" },
    ...patch,
  } as BotGroupConfig);

  const g = makeGroup();
  const v2Stamp = policyStamp(g, "owner", "proof");
  assert.ok(v2Stamp.startsWith("v2:"));

  const task: PersistedTaskRecord = {
    identity: { groupId: "g1", taskId: "t1", origin: "human" },
    intents: [{ intentId: "i1", targetBotId: "owner", waveKey: "w1", hop: 1, status: "dispatched" }],
    waves: { w1: { participantBotIds: ["owner"], dispatchedTargets: [] } },
    pendingAskSeqs: [10],
  } as unknown as PersistedTaskRecord;
  const option = { optionIndex: 0, optionId: "opt1", to: "proof", task: "校对" };
  const work: WorkReview = {
    workId: "w1",
    author: "author",
    owner: "owner",
    title: "终审",
    revision: 1,
    sources: [{ intentId: "i1", task: "译稿" }],
    ask: { id: "a1", seq: 10, stamp: v2Stamp, options: [option] },
  };

  // 无关成员增删/排序/配置变化不影响 v2 指纹
  const unrelatedChanged = makeGroup({
    members: [
      { botId: "newbie", isLead: false, handle: "newbie", focus: "新增", capabilities: ["code.read"] },
      baseMembers[2]!,
      baseMembers[0]!,
      baseMembers[1]!,
    ],
  });
  assert.equal(policyStamp(unrelatedChanged, "owner", "proof"), v2Stamp);
  assert.equal(verifyTarget(task, work, unrelatedChanged, option), 2);

  // 关闭 autonomousEnabled 必须拦截 409 policy_changed
  const disabledAuto = makeGroup({
    orchestration: { ...g.orchestration, autonomousEnabled: false },
  });
  assert.throws(
    () => verifyTarget(task, work, disabledAuto, option),
    (err: { code?: string; statusCode?: number; details?: { reason?: string } }) =>
      err.code === "botgroup_review_conflict" && err.statusCode === 409 && err.details?.reason === "policy_changed",
  );

  // 收回 owner 或 target 权限必须拦截 409 policy_changed
  const revokedOwner = makeGroup({
    members: baseMembers.map((m) => (m.botId === "owner" ? { ...m, capabilities: ["approval.request"] } : m)),
  });
  assert.throws(
    () => verifyTarget(task, work, revokedOwner, option),
    (err: { code?: string; statusCode?: number; details?: { reason?: string } }) =>
      err.code === "botgroup_review_conflict" && err.statusCode === 409 && err.details?.reason === "policy_changed",
  );
  const revokedTarget = makeGroup({
    members: baseMembers.map((m) => (m.botId === "proof" ? { ...m, resourceScopes: ["docs/"] } : m)),
  });
  assert.throws(
    () => verifyTarget(task, work, revokedTarget, option),
    (err: { code?: string; statusCode?: number; details?: { reason?: string } }) =>
      err.code === "botgroup_review_conflict" && err.statusCode === 409 && err.details?.reason === "policy_changed",
  );

  // 历史无前缀 stamp 向后兼容：原配置通过，变更成员后拦截 policy_changed
  const legacyStamp = createHash("sha256")
    .update(JSON.stringify([g.members, g.capabilityPolicyMode, g.orchestration, g.workspacePath]))
    .digest("hex");
  const legacyWork: WorkReview = { ...work, ask: { ...work.ask!, stamp: legacyStamp } };
  assert.equal(verifyTarget(task, legacyWork, g, option), 2);
  assert.throws(
    () => verifyTarget(task, legacyWork, unrelatedChanged, option),
    (err: { code?: string; statusCode?: number; details?: { reason?: string } }) =>
      err.code === "botgroup_review_conflict" && err.statusCode === 409 && err.details?.reason === "policy_changed",
  );
});

test("细分错误子码透出 reason 与可读提示，并对齐服务端选项首尾空白", async (t) => {
  const dir = await mkdtemp(resolve(tmpdir(), "rcodex-review-reasons-"));
  const store = new BotGroupStore(dir);
  const taskBotStore = new TaskBotStore(dir);
  await store.ensureRoot();
  await taskBotStore.ensureRoot();
  const members = ["editor", "translator", "proof"].map((handle, i) => ({ handle, botId: handle, isLead: i === 0 }));
  for (const m of members) await taskBotStore.createBot({ id: m.botId, name: m.handle, provider: "codex", workspacePath: dir });
  const policy = new BotGroupActionToolPolicy({ internalUrl: "http://localhost" });
  const tool = new BotGroupActionToolRouteService(policy);
  const calls: string[] = [];
  const sessions = new Map();
  const service = new BotGroupService({
    store,
    taskBotStore,
    botGroupActionToolPolicy: policy,
    sessions: {
      async startSession({ prompt }: { prompt: string }) {
        calls.push(prompt);
        const id = "s" + calls.length;
        if (calls.length < 3) {
          const turnId = prompt.match(/turnId=([a-f0-9-]+)/)?.[1];
          const token = actionMcpServers(id).rcodex_botgroup!.env.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!;
          const first = calls.length === 1;
          const workId = prompt.match(/"workId":"([^"]+)"/)?.[1];
          const args = first
            ? { handoffs: [{ to: "translator", task: "译稿", review: { mode: "new", title: "终审" } }] }
            : {
                question: "译稿确认？",
                options: ["交付", "修改"],
                review: { workId, revision: 1, purpose: "final" },
                nextActions: [{ optionIndex: 0, kind: "delegate", to: "proof", task: "仅校对译稿" }],
              };
          await tool.handleDurable(
            { socket: { remoteAddress: "::1" }, headers: { authorization: "Bearer " + token } } as never,
            { sessionId: id, operation: first ? "botgroup_delegate" : "botgroup_ask_user", arguments: { ...args, turnId } },
          );
        }
        const now = new Date().toISOString();
        const session = { id, status: "completed", provider: "codex", createdAt: now, updatedAt: now, events: [], approvals: [] };
        sessions.set(id, session);
        return session;
      },
      getSessionById: (id: string) => sessions.get(id),
      waitForSessionTerminal: async (id: string) => sessions.get(id),
      listRecentSessionEvents: (id: string) => [{
        seq: 1,
        message: { type: "session-output", sessionId: id, payload: { eventType: "item/completed", jsonPayload: { item: { type: "agentMessage", phase: "final_answer", text: "已处理" } } } },
      }],
      onSessionEvent: () => () => {},
      interruptSession: async () => undefined,
    } as never,
  });
  t.after(async () => {
    service.dispose();
    await rm(dir, { recursive: true, force: true, maxRetries: 4 });
  });

  const g = await service.createGroup({
    name: "子码测试",
    worktreeMode: "direct",
    members,
    workspacePath: dir,
    orchestration: { taskIsolationMode: "enforced" },
  });
  await service.sendGroupMessage(g.id, { content: "@editor 整理" });
  await service.waitForIdle();
  const ask = (await store.getMessageIndex(g.id)).pendingAsks?.[0]!;
  // 模拟历史/落盘卡片中选项自带首尾空白的场景
  await store.patchMessageMeta(g.id, ask.messageId, { askUserOptions: [" 交付 ", "修改"] });
  const body = {
    content: "交付",
    replyToAskSeq: ask.seq,
    replyToAskId: ask.messageId,
    reviewRevision: ask.review!.revision,
    optionId: ask.review!.options[0]!.optionId,
    clientRequestId: "r-reason-1",
  };
  const send = (patch = {}) =>
    handleBotGroupRoute(
      { method: "POST", pathname: "/botgroups/" + g.id + "/messages", authorized: true, searchParams: new URLSearchParams(), readBody: async () => ({ ...body, ...patch }) },
      service,
    );

  // option_mismatch & 防附加文本拼接红线
  const badText = await send({ content: "交付，并发布" });
  assert.equal(badText?.status, 400);
  assert.equal((badText?.body as { reason?: string }).reason, "option_mismatch");

  // revision_mismatch
  const badRev = await send({ reviewRevision: 99 });
  assert.equal(badRev?.status, 400);
  assert.equal((badRev?.body as { reason?: string }).reason, "revision_mismatch");

  // target_in_flight
  const ledger = service.ledger(g.id);
  let injectedIntentId = "";
  await ledger.write((f) => {
    const task = Object.values(f.tasks)[0]!;
    const [created] = addWave(task, ["proof"], "in-flight-test", "queue", 1);
    created!.status = "dispatched";
    injectedIntentId = created!.intentId;
  });
  const inFlight = await send();
  assert.equal(inFlight?.status, 409);
  assert.equal((inFlight?.body as { reason?: string }).reason, "target_in_flight");
  assert.equal((inFlight?.body as { message?: string }).message, "目标成员正在执行当前任务，请稍候再试");

  // 清除在途意图后，即使服务端选项为 " 交付 "，客户端传 "交付"（trim 后）仍可正常确认
  await ledger.write((f) => {
    const task = Object.values(f.tasks)[0]!;
    const targetIntent = task.intents.find((i) => i.intentId === injectedIntentId);
    if (targetIntent) delete task.waves[targetIntent.waveKey];
    task.intents = task.intents.filter((i) => i.intentId !== injectedIntentId);
  });
  const okTrim = await send({ content: "交付" });
  assert.equal(okTrim?.status, 200);
  await service.waitForIdle();
  assert.equal(calls.length, 3);
});

test("异步 deliverables 超时后直达拍板卡不回填且仍可正常确认", async (t) => {
  const dir = await mkdtemp(resolve(tmpdir(), "rcodex-review-async-deliv-"));
  const store = new BotGroupStore(dir);
  const taskBotStore = new TaskBotStore(dir);
  await store.ensureRoot();
  await taskBotStore.ensureRoot();
  const members = ["editor", "translator", "proof"].map((handle, i) => ({ handle, botId: handle, isLead: i === 0 }));
  for (const m of members) await taskBotStore.createBot({ id: m.botId, name: m.handle, provider: "codex", workspacePath: dir });
  const policy = new BotGroupActionToolPolicy({ internalUrl: "http://localhost" });
  const tool = new BotGroupActionToolRouteService(policy);
  const calls: string[] = [];
  const sessions = new Map();
  let resolveLateDeliverables!: () => void;
  const lateDone = new Promise<void>((r) => { resolveLateDeliverables = r; });

  const service = new BotGroupService({
    store,
    taskBotStore,
    botGroupActionToolPolicy: policy,
    collectTurnDeliverables: async (info) => {
      if (info.botId !== "translator") return [];
      await new Promise((r) => setTimeout(r, 1700));
      resolveLateDeliverables();
      return [{
        id: "deliv-1",
        fileName: "report.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        sizeBytes: 128,
        sha256: "0".repeat(64),
        category: "document",
        relPath: "report.docx",
        previewable: true,
        source: "group",
        groupId: "g",
        botId: "translator",
        botName: "translator",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      } as never];
    },
    sessions: {
      async startSession({ prompt }: { prompt: string }) {
        calls.push(prompt);
        const id = "s" + calls.length;
        if (calls.length < 3) {
          const turnId = prompt.match(/turnId=([a-f0-9-]+)/)?.[1];
          const token = actionMcpServers(id).rcodex_botgroup!.env.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!;
          const first = calls.length === 1;
          const workId = prompt.match(/"workId":"([^"]+)"/)?.[1];
          const args = first
            ? { handoffs: [{ to: "translator", task: "译稿", review: { mode: "new", title: "终审" } }] }
            : {
                question: "译稿确认？",
                options: ["交付", "修改"],
                review: { workId, revision: 1, purpose: "final" },
                nextActions: [{ optionIndex: 0, kind: "delegate", to: "proof", task: "仅校对译稿" }],
              };
          await tool.handleDurable(
            { socket: { remoteAddress: "::1" }, headers: { authorization: "Bearer " + token } } as never,
            { sessionId: id, operation: first ? "botgroup_delegate" : "botgroup_ask_user", arguments: { ...args, turnId } },
          );
        }
        const now = new Date().toISOString();
        const session = { id, status: "completed", provider: "codex", createdAt: now, updatedAt: now, events: [], approvals: [] };
        sessions.set(id, session);
        return session;
      },
      getSessionById: (id: string) => sessions.get(id),
      waitForSessionTerminal: async (id: string) => sessions.get(id),
      listRecentSessionEvents: (id: string) => [{
        seq: 1,
        message: { type: "session-output", sessionId: id, payload: { eventType: "item/completed", jsonPayload: { item: { type: "agentMessage", phase: "final_answer", text: "已处理" } } } },
      }],
      onSessionEvent: () => () => {},
      interruptSession: async () => undefined,
    } as never,
  });
  t.after(async () => {
    service.dispose();
    await rm(dir, { recursive: true, force: true, maxRetries: 4 });
  });

  const g = await service.createGroup({
    name: "异步成品测试",
    worktreeMode: "direct",
    members,
    workspacePath: dir,
    orchestration: { taskIsolationMode: "enforced" },
  });
  await service.sendGroupMessage(g.id, { content: "@editor 整理" });
  await service.waitForIdle();
  await lateDone;
  await new Promise((r) => setTimeout(r, 80));

  const ask = (await store.getMessageIndex(g.id)).pendingAsks?.[0]!;
  const askMsg = (await store.queryMessages(g.id, { aroundSeq: ask.seq, limit: 1 })).messages.find((m) => m.seq === ask.seq);
  assert.equal(askMsg?.meta?.deliverables?.length ?? 0, 0);

  const res = await handleBotGroupRoute(
    {
      method: "POST",
      pathname: "/botgroups/" + g.id + "/messages",
      authorized: true,
      searchParams: new URLSearchParams(),
      readBody: async () => ({
        content: "交付",
        replyToAskSeq: ask.seq,
        replyToAskId: ask.messageId,
        reviewRevision: ask.review!.revision,
        optionId: ask.review!.options[0]!.optionId,
        clientRequestId: "r-deliv-1",
      }),
    },
    service,
  );
  assert.equal(res?.status, 200);
  await service.waitForIdle();
  assert.equal(calls.length, 3);
});

test("T03 修复验证：预检拦截 review_target_is_author（409 可重试不耗名额），动态复验失败保留 QA 正文且不置 waiting_user", async (t) => {
  const dir = await mkdtemp(resolve(tmpdir(), "rcodex-review-p0-t03-"));
  const store = new BotGroupStore(dir);
  const taskBotStore = new TaskBotStore(dir);
  await store.ensureRoot();
  await taskBotStore.ensureRoot();
  const members = ["author", "qa", "ui"].map((handle, i) => ({
    handle,
    botId: handle,
    isLead: i === 0,
    capabilities: ["code.review", "orchestrate.delegate", "approval.request"] as never,
  }));
  for (const m of members) await taskBotStore.createBot({ id: m.botId, name: m.handle, provider: "codex", workspacePath: dir });
  const policy = new BotGroupActionToolPolicy({ internalUrl: "http://localhost" });
  const tool = new BotGroupActionToolRouteService(policy);
  const calls: string[] = [];
  const toolResults: Array<{ step: string; statusCode: number; body: Record<string, unknown> }> = [];
  const sessions = new Map();
  let mode: "preflight_retry" | "dynamic_revoke" = "preflight_retry";
  const makeService = () => new BotGroupService({
    store,
    taskBotStore,
    botGroupActionToolPolicy: policy,
    sessions: {
      async startSession({ prompt }: { prompt: string }) {
        calls.push(prompt);
        const id = "s" + calls.length;
        const turnId = prompt.match(/turnId=([a-f0-9-]+)/)?.[1];
        const token = actionMcpServers(id).rcodex_botgroup!.env.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!;
        if (calls.length === 1) {
          const res = await tool.handleDurable(
            { socket: { remoteAddress: "::1" }, headers: { authorization: "Bearer " + token } } as never,
            {
              sessionId: id,
              operation: "botgroup_delegate",
              arguments: {
                turnId,
                handoffs: [{ to: "qa", task: "请终审交付", review: { mode: "new", title: "第1轮终审" } }],
              },
            },
          );
          toolResults.push({ step: "author_delegate_with_review", statusCode: res.statusCode, body: res.body as Record<string, unknown> });
        } else if (calls.length === 2) {
          const workId = prompt.match(/"workId":"([^"]+)"/)?.[1];
          if (mode === "preflight_retry") {
            // 1) 上游带 review 时，普通委派仍被关闭（保留终审隔离语义）
            const delegateRes = await tool.handleDurable(
              { socket: { remoteAddress: "::1" }, headers: { authorization: "Bearer " + token } } as never,
              { sessionId: id, operation: "botgroup_delegate", arguments: { turnId, handoffs: [{ to: "author", task: "退回修复" }] } },
            );
            toolResults.push({ step: "qa_plain_delegate_blocked", statusCode: delegateRes.statusCode, body: delegateRes.body as Record<string, unknown> });
            // 2) final 指向原作者：预检同步拒绝，返回 review_target_is_author + retryable: true
            const badAsk = await tool.handleDurable(
              { socket: { remoteAddress: "::1" }, headers: { authorization: "Bearer " + token } } as never,
              {
                sessionId: id,
                operation: "botgroup_ask_user",
                arguments: {
                  turnId,
                  question: "发现 2 项 P1，退回作者修复？",
                  options: ["退回作者修复", "暂缓"],
                  review: { workId, revision: 1, purpose: "final" },
                  nextActions: [{ optionIndex: 0, kind: "delegate", to: "author", task: "修复 2 项 P1" }],
                },
              },
            );
            toolResults.push({ step: "qa_ask_user_targets_author", statusCode: badAsk.statusCode, body: badAsk.body as Record<string, unknown> });
            // 3) 不耗名额、无空卡，同轮可修正为指向合法第三方 ui
            const goodAsk = await tool.handleDurable(
              { socket: { remoteAddress: "::1" }, headers: { authorization: "Bearer " + token } } as never,
              {
                sessionId: id,
                operation: "botgroup_ask_user",
                arguments: {
                  turnId,
                  question: "确认后交给 UI 验收？",
                  options: ["交给 UI", "暂缓"],
                  review: { workId, revision: 1, purpose: "final" },
                  nextActions: [{ optionIndex: 0, kind: "delegate", to: "ui", task: "开展视觉验收" }],
                },
              },
            );
            toolResults.push({ step: "qa_ask_user_corrected", statusCode: goodAsk.statusCode, body: goodAsk.body as Record<string, unknown> });
          } else {
            // dynamic_revoke: 预检通过后撤权，触发 beforeAppend 动态复验失败
            const goodAsk = await tool.handleDurable(
              { socket: { remoteAddress: "::1" }, headers: { authorization: "Bearer " + token } } as never,
              {
                sessionId: id,
                operation: "botgroup_ask_user",
                arguments: {
                  turnId,
                  question: "确认后交给 UI 验收？",
                  options: ["交给 UI", "暂缓"],
                  review: { workId, revision: 1, purpose: "final" },
                  nextActions: [{ optionIndex: 0, kind: "delegate", to: "ui", task: "开展视觉验收" }],
                },
              },
            );
            toolResults.push({ step: "qa_ask_user_before_revoke", statusCode: goodAsk.statusCode, body: goodAsk.body as Record<string, unknown> });
            // 预检通过后收回 qa 的 orchestrate.delegate 权限（模拟并发撤权）
            const current = await store.getGroup(groupId);
            await store.updateGroup(groupId, {
              members: current!.members.map((m) => (m.botId === "qa" ? { ...m, capabilities: ["code.review", "approval.request"] } : m)),
            });
          }
        }
        const now = new Date().toISOString();
        const session = { id, status: "completed", provider: "codex", createdAt: now, updatedAt: now, events: [], approvals: [] };
        sessions.set(id, session);
        return session;
      },
      getSessionById: (id: string) => sessions.get(id),
      waitForSessionTerminal: async (id: string) => sessions.get(id),
      listRecentSessionEvents: (id: string) => [{
        seq: 1,
        message: { type: "session-output", sessionId: id, payload: { eventType: "item/completed", jsonPayload: { item: { type: "agentMessage", phase: "final_answer", text: id === "s2" ? "QA 结论：发现 2 项 P1 阻塞项，需退回作者修复。" : "已提交审查" } } } },
      }],
      onSessionEvent: () => () => {},
      interruptSession: async () => undefined,
    } as never,
  });

  // 子场景 A：预检直接拒绝 review_target_is_author 且同轮修正成功
  let service = makeService();
  let groupId = "";
  t.after(async () => {
    service.dispose();
    await rm(dir, { recursive: true, force: true, maxRetries: 4 });
  });
  const g1 = await service.createGroup({
    name: "P0-T03-预检拒绝与修正",
    worktreeMode: "direct",
    members,
    workspacePath: dir,
    orchestration: { taskIsolationMode: "enforced", autonomousEnabled: true },
  });
  groupId = g1.id;
  await service.sendGroupMessage(g1.id, { content: "@author 开始" });
  await service.waitForIdle();

  assert.equal(toolResults.find((r) => r.step === "qa_plain_delegate_blocked")?.body.error, "delegate_not_allowed");
  const badPreflight = toolResults.find((r) => r.step === "qa_ask_user_targets_author")!;
  assert.equal(badPreflight.statusCode, 409);
  assert.equal(badPreflight.body.ok, false);
  assert.equal(badPreflight.body.error, "review_target_is_author");
  assert.equal(badPreflight.body.code, "botgroup_review_conflict");
  assert.equal(badPreflight.body.reason, "review_target_is_author");
  assert.equal(badPreflight.body.retryable, true);
  assert.match(String(badPreflight.body.message), /最终确认不能直接退回提交人/);

  const goodPreflight = toolResults.find((r) => r.step === "qa_ask_user_corrected")!;
  assert.equal(goodPreflight.body.ok, true);
  assert.equal(goodPreflight.body.status, "accepted");
  const ask1 = (await store.getMessageIndex(g1.id)).pendingAsks?.[0];
  assert.ok(ask1?.review?.enabled);
  assert.equal(ask1.review.options[0]?.to, "ui");
  // 未泄露 author/owner 到公屏 meta.review
  const askMsg1 = (await store.queryMessages(g1.id, { aroundSeq: ask1.seq, limit: 1 })).messages.find((m) => m.seq === ask1.seq);
  assert.equal("author" in (askMsg1?.meta?.review ?? {}), false);
  assert.equal("owner" in (askMsg1?.meta?.review ?? {}), false);

  // 子场景 B（T05）：预检后撤权触发 beforeAppend 动态复验拒绝，保留 QA 正文且禁止置 waiting_user
  calls.length = 0;
  toolResults.length = 0;
  mode = "dynamic_revoke";
  const g2 = await service.createGroup({
    name: "P0-T05-动态撤权保留正文",
    worktreeMode: "direct",
    capabilityPolicyMode: "enforced",
    members,
    workspacePath: dir,
    orchestration: { taskIsolationMode: "enforced", autonomousEnabled: true },
  });
  groupId = g2.id;
  await service.sendGroupMessage(g2.id, { content: "@author 开始" });
  await service.waitForIdle();

  assert.equal(toolResults.find((r) => r.step === "qa_ask_user_before_revoke")?.body.ok, true);
  const g2Messages = (await store.queryMessages(g2.id, { limit: 20 })).messages;
  const qaMsg = g2Messages.find((m) => m.senderBotId === "qa");
  assert.ok(qaMsg, "QA 审查正文必须保留");
  assert.match(qaMsg.content, /发现 2 项 P1 阻塞项/);
  assert.match(qaMsg.content, /终审卡片未能发出/);
  assert.equal(qaMsg.meta?.askUser, undefined);
  assert.equal(qaMsg.meta?.review, undefined);
  assert.equal((qaMsg.meta?.reviewConflict as { reason?: string } | undefined)?.reason, "capability_denied");
  const g2Task = Object.values((await service.ledger(g2.id).read()).tasks)[0]!;
  assert.equal(g2Task.status, "needs_attention");
  assert.notEqual(g2Task.status, "waiting_user");
  assert.deepEqual(g2Task.pendingAskSeqs, []);
  assert.equal(g2Task.intents.at(-1)?.status, "completed");
});

test("T01 连续 9 轮普通交接自动流转（QA 9 次、UI 9 次、内部确认卡 0 张、无第 10 轮）", async (t) => {
  const dir = await mkdtemp(resolve(tmpdir(), "rcodex-review-t01-9rounds-"));
  const store = new BotGroupStore(dir);
  const taskBotStore = new TaskBotStore(dir);
  await store.ensureRoot();
  await taskBotStore.ensureRoot();
  const members = ["dev", "qa", "ui"].map((handle, i) => ({
    handle,
    botId: handle,
    isLead: i === 0,
    capabilities: ["code.review", "orchestrate.delegate", "approval.request"] as never,
  }));
  for (const m of members) await taskBotStore.createBot({ id: m.botId, name: m.handle, provider: "codex", workspacePath: dir });
  const policy = new BotGroupActionToolPolicy({ internalUrl: "http://localhost" });
  const tool = new BotGroupActionToolRouteService(policy);
  const counts = { dev: 0, qa: 0, ui: 0 };
  const calls: string[] = [];
  const sessions = new Map();
  const service = new BotGroupService({
    store,
    taskBotStore,
    botGroupActionToolPolicy: policy,
    sessions: {
      async startSession({ prompt, skillContext }: { prompt: string; skillContext?: { botId?: string } }) {
        calls.push(prompt);
        const id = "s" + calls.length;
        const turnId = prompt.match(/turnId=([a-f0-9-]+)/)?.[1];
        const token = actionMcpServers(id).rcodex_botgroup!.env.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!;
        const isDev = skillContext?.botId === "dev";
        const isQa = skillContext?.botId === "qa";
        let handoff: { to: string; task: string } | undefined;
        let text = "完成";
        if (isDev) {
          counts.dev++;
          handoff = { to: "qa", task: `第 ${counts.dev}/9 轮提交，请审查（无 P0/P1 普通委派给 ui）` };
          text = `第 ${counts.dev}/9 轮已提交`;
        } else if (isQa) {
          counts.qa++;
          handoff = { to: "ui", task: `第 ${counts.qa}/9 轮 PASS，请开展 UI 验收` };
          text = `第 ${counts.qa}/9 轮审查 PASS`;
        } else {
          counts.ui++;
          if (counts.ui < 9) {
            handoff = { to: "dev", task: `第 ${counts.ui}/9 轮 UI PASS，请进入第 ${counts.ui + 1}/9 轮` };
          }
          text = `第 ${counts.ui}/9 轮 UI PASS`;
        }
        if (handoff) {
          const res = await tool.handleDurable(
            { socket: { remoteAddress: "::1" }, headers: { authorization: "Bearer " + token } } as never,
            { sessionId: id, operation: "botgroup_delegate", arguments: { turnId, handoffs: [handoff] } },
          );
          assert.equal(res.body.ok, true, JSON.stringify({ counts, res }));
        }
        const now = new Date().toISOString();
        const session = { id, status: "completed", provider: "codex", createdAt: now, updatedAt: now, events: [], approvals: [] };
        sessions.set(id, session);
        return session;
      },
      getSessionById: (id: string) => sessions.get(id),
      waitForSessionTerminal: async (id: string) => sessions.get(id),
      listRecentSessionEvents: (id: string) => [{
        seq: 1,
        message: { type: "session-output", sessionId: id, payload: { eventType: "item/completed", jsonPayload: { item: { type: "agentMessage", phase: "final_answer", text: `完成 ${id}` } } } },
      }],
      onSessionEvent: () => () => {},
      interruptSession: async () => undefined,
    } as never,
  });
  t.after(async () => {
    service.dispose();
    await rm(dir, { recursive: true, force: true, maxRetries: 4 });
  });

  const g = await service.createGroup({
    name: "T01九轮自动流转",
    worktreeMode: "direct",
    members,
    workspacePath: dir,
    orchestration: { taskIsolationMode: "enforced", autonomousEnabled: true, maxAutonomousHops: 30 },
  });
  await service.sendGroupMessage(g.id, { content: "@dev 启动九轮连续迭代" });
  await service.waitForIdle();

  assert.deepEqual(counts, { dev: 9, qa: 9, ui: 9 });
  assert.equal((await store.getMessageIndex(g.id)).pendingAsks?.length ?? 0, 0);
  const task = Object.values((await service.ledger(g.id).read()).tasks)[0]!;
  assert.equal(task.reviews?.length ?? 0, 0);
  assert.equal(task.status, "completed");
});

test("T02 第 2 轮 P1 普通退回原作者修复并复审通过，UI 仅收修复版且内部拍板 0 次", async (t) => {
  const dir = await mkdtemp(resolve(tmpdir(), "rcodex-review-t02-rework-"));
  const store = new BotGroupStore(dir);
  const taskBotStore = new TaskBotStore(dir);
  await store.ensureRoot();
  await taskBotStore.ensureRoot();
  const members = ["dev", "qa", "ui"].map((handle, i) => ({
    handle,
    botId: handle,
    isLead: i === 0,
    capabilities: ["code.review", "orchestrate.delegate", "approval.request"] as never,
  }));
  for (const m of members) await taskBotStore.createBot({ id: m.botId, name: m.handle, provider: "codex", workspacePath: dir });
  const policy = new BotGroupActionToolPolicy({ internalUrl: "http://localhost" });
  const tool = new BotGroupActionToolRouteService(policy);
  const uiReceivedTasks: string[] = [];
  let devRound = 0;
  let qaRound = 0;
  let calls = 0;
  const sessions = new Map();
  const service = new BotGroupService({
    store,
    taskBotStore,
    botGroupActionToolPolicy: policy,
    sessions: {
      async startSession({ prompt, skillContext }: { prompt: string; skillContext?: { botId?: string } }) {
        calls++;
        const id = "s" + calls;
        const turnId = prompt.match(/turnId=([a-f0-9-]+)/)?.[1];
        const token = actionMcpServers(id).rcodex_botgroup!.env.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!;
        const isDev = skillContext?.botId === "dev";
        const isQa = skillContext?.botId === "qa";
        let handoff: { to: string; task: string } | undefined;
        if (isDev) {
          devRound++;
          handoff = devRound === 1
            ? { to: "qa", task: "第2轮初版 commit-r2-bad" }
            : { to: "qa", task: "第2轮修复版 commit-r2-fixed" };
        } else if (isQa) {
          qaRound++;
          handoff = qaRound === 1
            ? { to: "dev", task: "P1 阻塞：边界越界，普通退回作者修复" }
            : { to: "ui", task: "第2轮修复版 commit-r2-fixed 复审 PASS" };
        } else {
          uiReceivedTasks.push(prompt);
        }
        if (handoff) {
          const res = await tool.handleDurable(
            { socket: { remoteAddress: "::1" }, headers: { authorization: "Bearer " + token } } as never,
            { sessionId: id, operation: "botgroup_delegate", arguments: { turnId, handoffs: [handoff] } },
          );
          assert.equal(res.body.ok, true);
        }
        const now = new Date().toISOString();
        const session = { id, status: "completed", provider: "codex", createdAt: now, updatedAt: now, events: [], approvals: [] };
        sessions.set(id, session);
        return session;
      },
      getSessionById: (id: string) => sessions.get(id),
      waitForSessionTerminal: async (id: string) => sessions.get(id),
      listRecentSessionEvents: (id: string) => [{
        seq: 1,
        message: { type: "session-output", sessionId: id, payload: { eventType: "item/completed", jsonPayload: { item: { type: "agentMessage", phase: "final_answer", text: "已处理" } } } },
      }],
      onSessionEvent: () => () => {},
      interruptSession: async () => undefined,
    } as never,
  });
  t.after(async () => {
    service.dispose();
    await rm(dir, { recursive: true, force: true, maxRetries: 4 });
  });

  const g = await service.createGroup({
    name: "T02返工复审",
    worktreeMode: "direct",
    members,
    workspacePath: dir,
    orchestration: { taskIsolationMode: "enforced", autonomousEnabled: true, maxAutonomousHops: 30 },
  });
  await service.sendGroupMessage(g.id, { content: "@dev 开始第2轮" });
  await service.waitForIdle();

  assert.equal(devRound, 2);
  assert.equal(qaRound, 2);
  assert.equal(uiReceivedTasks.length, 1);
  assert.match(uiReceivedTasks[0]!, /commit-r2-fixed/);
  assert.doesNotMatch(uiReceivedTasks[0]!, /commit-r2-bad/);
  assert.equal((await store.getMessageIndex(g.id)).pendingAsks?.length ?? 0, 0);
  const task = Object.values((await service.ledger(g.id).read()).tasks)[0]!;
  assert.equal(task.reviews?.length ?? 0, 0);
});
