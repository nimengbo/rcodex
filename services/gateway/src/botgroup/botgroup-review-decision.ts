import {randomUUID,createHash} from "node:crypto";
import type {BotGroupActionContext} from "./botgroup-action-tool-policy.js";
import {getDelegateTargetBlockReason} from "./botgroup-action-arbiter.js";
import {evaluateMemberCapabilityGate} from "./botgroup-write-guard.js";
import {checkReview,type ReviewConflictMeta,type ReviewOption,type WorkReview} from "./botgroup-work-review.js";
import { reviewState } from "./botgroup-review-projection.js";
import {BotGroupValidationError, BOTGROUP_DEFAULT_AUTONOMOUS_HOPS, type BotGroupConfig, type BotGroupMemberBinding, type BotGroupMessage, type BotGroupTaskOrigin} from "./botgroup-types.js";
import {addWave,deliveryScope, type PersistedTaskRecord, type BotGroupTaskLedger} from "./botgroup-task-ledger.js";
import type { BotGroupStore, AppendGroupMessageInput } from "./botgroup-store.js";
import type { BotGroupDeliveryCoordinator, DeliveryScope } from "./botgroup-delivery.js";

function reviewForAsk(task: PersistedTaskRecord | undefined, id: string) {
  for (const w of task?.reviews ?? []) {
    if (w.ask?.id === id) return w;
    const previous = w.previous?.find(r => r.ask.id === id);
    if (previous) return {...w,...previous,revision:previous.decision.reviewRevision};
  }
  return undefined;
}

function decisionById(task: PersistedTaskRecord | undefined, id: unknown) {
  if (typeof id !== "string") return;
  for (const w of task?.reviews ?? []) {
    if (w.decision?.id === id) return w.decision;
    const previous = w.previous?.find(r => r.decision.id === id);
    if (previous) return previous.decision;
  }
  return undefined;
}

export interface ReviewDelegateTargetCheckInput {
  author?: string;
  owner: string;
  targetBotId: string;
  task: string;
  members: readonly BotGroupMemberBinding[];
  capabilityPolicyMode?: BotGroupConfig["capabilityPolicyMode"];
  allowedTargetBotIds?: ReadonlySet<string>;
  origin?: BotGroupTaskOrigin;
  wave?: {
    participantBotIds: readonly string[];
    isExplicitSynthesisTurn: boolean;
    alreadyDispatchedTargets?: ReadonlySet<string>;
  };
  meta?: ReviewConflictMeta;
}

/**
 * 预检（sealOptions）与落盘/点击复验（verifyTarget）共用的终审直达目标校验函数。
 * 先判定原作者限制（review_target_is_author），再校验自派、白名单、能力门禁与波次去重规则。
 */
export function validateReviewDelegateTarget(input: ReviewDelegateTargetCheckInput): void {
  const { author, owner, targetBotId, task, members, capabilityPolicyMode, allowedTargetBotIds, origin, wave, meta } = input;
  checkReview(typeof task === "string" && task.trim(), "invalid_click_payload", 400, undefined, meta);
  if (author) {
    checkReview(targetBotId !== author, "review_target_is_author", 409, undefined, meta);
  }
  const ownerMember = members.find((m) => m.botId === owner);
  const targetMember = members.find((m) => m.botId === targetBotId);
  checkReview(targetMember && targetBotId !== owner, "capability_denied", 403, undefined, meta);
  if (allowedTargetBotIds) {
    checkReview(allowedTargetBotIds.has(targetBotId), "capability_denied", 403, undefined, meta);
  }
  if (capabilityPolicyMode) {
    checkReview(
      ownerMember
        && evaluateMemberCapabilityGate(ownerMember, "approval.request", capabilityPolicyMode).allowed
        && evaluateMemberCapabilityGate(ownerMember, "orchestrate.delegate", capabilityPolicyMode).allowed,
      "capability_denied",
      403,
      undefined,
      meta,
    );
  } else {
    checkReview(ownerMember, "capability_denied", 403, undefined, meta);
  }
  checkReview(
    !getDelegateTargetBlockReason(targetBotId, task, {
      senderBotId: owner,
      availableMemberIds: new Set(members.map((m) => m.botId)),
      origin,
      wave,
    }),
    "capability_denied",
    403,
    undefined,
    meta,
  );
}

export function sealOptions(ctx:BotGroupActionContext,labels:string[],raw:unknown):ReviewOption[]{
  const options:ReviewOption[]=labels.map((_,optionIndex)=>({optionIndex,optionId:randomUUID()}));
  if(raw===undefined) return options;
  checkReview(ctx.allowDirect && Array.isArray(raw) && raw.length===1,"capability_denied",403);
  const action=raw[0];
  checkReview(action && action.kind==="delegate" && Number.isInteger(action.optionIndex) &&
    options[action.optionIndex] && typeof action.to==="string" && typeof action.task==="string" &&
    action.task.trim() && action.task.length<=2000 && !/[\u0000-\u0008\u200b-\u200f\u202a-\u202e\u2066-\u2069]/u.test(action.task),"invalid_click_payload",400);
  const members=ctx.members.filter(m=>m.botId===action.to || m.handle===action.to.replace(/^@/,""));
  const to=members[0]?.botId;
  checkReview(members.length===1 && to,"capability_denied",403);
  const owner=ctx.reviewInput?.owner ?? ctx.botId;
  checkReview(owner===ctx.botId,"capability_denied",403);
  validateReviewDelegateTarget({
    author:ctx.reviewInput?.author,
    owner,
    targetBotId:to,
    task:action.task.trim(),
    members:ctx.members,
    capabilityPolicyMode:ctx.capabilityPolicyMode,
    allowedTargetBotIds:ctx.allowedTargetBotIds,
    origin:ctx.origin,
    wave:ctx.wave,
  });
  Object.assign(options[action.optionIndex],{to,task:action.task.trim()});
  return options;
}

export interface Click {optionId:string;reviewRevision:number;clientRequestId:string}
export function parseClick(body:Record<string,unknown>):Click|undefined {
  if(body.optionId===undefined && body.reviewRevision===undefined) return;
  const {optionId,reviewRevision,clientRequestId,replyToAskId,replyToAskSeq}=body;
  checkReview([optionId,clientRequestId,replyToAskId].every(v=>typeof v==="string" && v.trim() && v.length<=128) &&
    Number.isSafeInteger(replyToAskSeq) && Number.isSafeInteger(reviewRevision) && typeof body.content==="string" &&
    Object.keys(body).every(k=>["optionId","replyToAskId","replyToAskSeq","content","reviewRevision","clientRequestId","clientMessageId"].includes(k)),"invalid_click_payload",400);
  return {optionId,reviewRevision,clientRequestId} as Click;
}
export interface ReviewDecision extends Click {
  id:string;seq:number;intentId:string;at:string;queued?:boolean;
}

function legacyPolicyStamp(g:BotGroupConfig) {
  return createHash("sha256").update(JSON.stringify([g.members,g.capabilityPolicyMode,g.orchestration,g.workspacePath])).digest("hex");
}

function memberPolicySnapshot(g:BotGroupConfig,botId:string|undefined) {
  if(!botId) return null;
  const member=g.members.find(m=>m.botId===botId);
  if(!member) return null;
  return {
    botId:member.botId,
    isLead:member.isLead,
    handle:member.handle,
    capabilities:[...(member.capabilities??[])].sort(),
    resourceScopes:member.resourceScopes?[...member.resourceScopes].sort():undefined,
  };
}

/** 按主体收敛的权限策略指纹（v2），无关成员增删/排序/配置变化不再作废旧卡；不传 ownerBotId 时回退历史指纹。 */
export function policyStamp(g:BotGroupConfig,ownerBotId?:string,targetBotId?:string) {
  if(!ownerBotId) return legacyPolicyStamp(g);
  const digest=createHash("sha256").update(JSON.stringify([
    g.enabled,
    g.orchestration.autonomousEnabled!==false,
    g.orchestration.maxAutonomousHops??BOTGROUP_DEFAULT_AUTONOMOUS_HOPS,
    g.capabilityPolicyMode,
    g.workspacePath,
    memberPolicySnapshot(g,ownerBotId),
    memberPolicySnapshot(g,targetBotId),
  ])).digest("hex");
  return `v2:${digest}`;
}

function optionFor(w:WorkReview,ask:BotGroupMessage,click:Click,content:string,groupId?:string){
  const meta={groupId,askSeq:ask.seq};
  checkReview(w.ask?.id===ask.id && w.ask.seq===ask.seq,"ask_superseded",400,undefined,meta);
  checkReview(w.revision===click.reviewRevision,"revision_mismatch",400,undefined,meta);
  const option=w.ask.options.find(o=>o.optionId===click.optionId);
  const rawOption=option && Array.isArray(ask.meta?.askUserOptions) ? ask.meta.askUserOptions[option.optionIndex] : undefined;
  checkReview(option && typeof rawOption==="string" && (rawOption===content || rawOption.trim()===content),"option_mismatch",400,undefined,meta);
  if(w.decision) checkReview(w.decision.optionId===click.optionId,"option_conflict",409,undefined,meta);
  return option;
}

export function verifyTarget(t:PersistedTaskRecord,w:WorkReview,g:BotGroupConfig,o:ReviewOption) {
  const meta={groupId:g.id,askSeq:w.ask?.seq};
  const owner=g.members.find(m=>m.botId===w.owner);
  if (!o.to) {
    checkReview(g.enabled,"policy_changed",409,undefined,meta);
    checkReview(owner,"member_disabled",409,undefined,meta);
    checkReview(t.identity.groupId===g.id &&
      t.identity.origin==="human" && !o.task && !w.frozen,"revision_mismatch",409,undefined,meta);
    return 1;
  }
  const source=t.intents.find(i=>i.intentId===w.sources.at(-1)?.intentId);
  const wave=source && t.waves[source.waveKey];
  const stamp=w.ask?.stamp;
  const stampMatches=typeof stamp==="string" && (
    stamp.startsWith("v2:")
      ? stamp===policyStamp(g,w.owner,o.to)
      : stamp===legacyPolicyStamp(g)
  );
  checkReview(g.enabled && g.orchestration.autonomousEnabled!==false &&
    t.identity.origin==="human" && t.identity.groupId===g.id && stampMatches &&
    source && wave && source.targetBotId===w.owner && wave.participantBotIds.length===1 &&
    source.hop<(g.orchestration.maxAutonomousHops??BOTGROUP_DEFAULT_AUTONOMOUS_HOPS),"policy_changed",409,undefined,meta);
  checkReview(owner,"member_disabled",409,undefined,meta);
  checkReview(o.to && o.task,"invalid_click_payload",400,undefined,meta);
  validateReviewDelegateTarget({
    author:w.author,
    owner:w.owner,
    targetBotId:o.to,
    task:o.task,
    members:g.members,
    capabilityPolicyMode:g.capabilityPolicyMode,
    origin:t.identity.origin,
    wave:{
      participantBotIds:wave.participantBotIds,
      isExplicitSynthesisTurn:false,
      alreadyDispatchedTargets:new Set(wave.dispatchedTargets),
    },
    meta,
  });
  return source.hop+1;
}

// 群发送队列内执行。台账先提交，消息投影只使用封存的文本，重试不生成第二个波次。
export async function submitReview(p:{
  group:BotGroupConfig;ledger:BotGroupTaskLedger;store:BotGroupStore;click:Click;ask:BotGroupMessage;
  content:string;senderName:string;enabled:Set<string>;delivery:BotGroupDeliveryCoordinator;
  append:(input:AppendGroupMessageInput)=>Promise<BotGroupMessage>;
  settled:(seq:number,reply:number)=>Promise<void>;
}){
  const {group:g,ledger,click,ask,store}=p;
  const meta={groupId:g.id,askSeq:ask.seq};
  const taskId=ask.meta?.taskId;
  checkReview(taskId && ask.meta?.review,"invalid_click_payload",400,undefined,meta);
  const snapshot=await ledger.read();
  const task=snapshot.tasks[taskId];
  const work=reviewForAsk(task,ask.id);
  checkReview(task && work && work.owner===ask.senderBotId,"ask_superseded",409,undefined,meta);
  const o=optionFor(work,ask,click,p.content,g.id);
  for(const row of Object.values(snapshot.tasks)) {
    checkReview(!row.reviews?.some(w=>
      (w.decision?.clientRequestId===click.clientRequestId && w.ask?.id!==ask.id) ||
      w.previous?.some(r=>r.decision.clientRequestId===click.clientRequestId && r.ask.id!==ask.id)),"request_id_reused",409,undefined,meta);
  }
  const to=o.to ?? work.owner;
  const readResult=async(decision:ReviewDecision)=>{
    const index=await store.getMessageIndex(g.id);
    const pendingAsks=index.pendingAsks??[];
    const current=await ledger.getTask(taskId);
    const i=current?.intents.find(i=>i.intentId===decision.intentId);
    return {alreadyResolved:true as const,askStatus:"resolved" as const,resolvedBySeq:decision.seq,
      decisionId:decision.id,intentId:decision.intentId,receiptState:i?.status==="dispatched" ?
        i.accepted?"accepted":"starting":i?.status==="prepared"&&decision.queued?"queued":i?.status,
      pendingAsk:!!pendingAsks.length,pendingAskCount:pendingAsks.length,pendingAsks};
  };
  let decision=work.decision;
  if(decision && (decision.queued || task.status!=="running")) return readResult(decision);
  checkReview(p.enabled.has(to) && p.enabled.has(work.owner),"member_disabled",409,undefined,meta);
  checkReview(!o.to || !ask.meta?.deliverables?.length,"deliverables_conflict",409,undefined,meta);
  const hop=verifyTarget(task,work,g,o);
  if(!decision) checkReview((await store.inspectAskMessage(g.id,{seq:ask.seq})).status==="pending","ask_not_pending",409,undefined,meta);
  const id=decision?.id??randomUUID();
  const prior=decision && (await store.queryMessages(g.id,{aroundSeq:decision.seq,limit:1})).messages
    .find(m=>m.seq===decision!.seq && m.meta?.decisionId===id);
  if(!prior) await p.append({
    senderType:"user",senderName:p.senderName,kind:"chat",content:p.content,
    meta:{decisionId:id,targetSource:o.to?"approved_next":"ask_owner",routeReason:"claim",replyToAskSeq:ask.seq,
      replyToAskId:ask.id,resolvedAskSeqs:[ask.seq],taskId,receiptState:"prepared",targetBotId:to},
    beforeAppend:async msg=>{
      decision=await ledger.update(taskId,undefined,t=>{
        const w=t.reviews?.find(r=>r.ask?.id===ask.id);
        checkReview(w && (t.status==="waiting_user" || t.status==="running"),"ask_not_pending",409,undefined,meta);
        const option=optionFor(w,ask,click,p.content,g.id);
        checkReview(option.to===o.to && (option.to??w.owner)===to && verifyTarget(t,w,g,option)===hop,"policy_changed",409,undefined,meta);
        if(w.decision){
          checkReview(w.decision.id===id && !w.decision.queued,"option_conflict",409,undefined,meta);
          w.decision.seq=msg.seq;
          const i=t.intents.find(i=>i.intentId===w.decision!.intentId);
          checkReview(i?.status==="prepared","ask_not_pending",409,undefined,meta);
          i.sourceMessageSeq=msg.seq;
          return w.decision;
        }
        checkReview(t.pendingAskSeqs.includes(ask.seq) && !w.frozen,"ask_not_pending",409,undefined,meta);
        checkReview(!t.intents.some(i=>i.status==="uncertain"),"task_uncertain",409,undefined,meta);
        checkReview(!t.intents.some(i=>i.targetBotId===to && ["prepared","dispatched"].includes(i.status)),"target_in_flight",409,undefined,meta);
        t.pendingAskSeqs=t.pendingAskSeqs.filter(s=>s!==ask.seq);
        t.status="running";
        w.frozen=!!option.to;
        const intent=addWave(t,[to],id,"queue",hop,undefined,msg.seq)[0]!;
        Object.assign(intent,{replyToAskSeq:ask.seq,approvalId:id,...(option.to ?
          {fromBotId:w.owner} : {workId:w.workId,inputRevision:w.revision})});
        return w.decision={...click,id,seq:msg.seq,intentId:intent.intentId,at:msg.createdAt};
      },true);
    },
  });
  checkReview(decision,"ask_not_pending",409,undefined,meta);
  const d=decision;
  await p.settled(ask.seq,d.seq);
  const latest=await ledger.getTask(taskId);
  const i=latest?.intents.find(i=>i.intentId===d.intentId);
  checkReview(latest?.status==="running" && i?.status==="prepared","ask_not_pending",409,undefined,meta);
  p.delivery.startChain({groupId:g.id,senderName:p.senderName,content:o.task??p.content,targetBotIds:[to],
    scope:{...deliveryScope(latest,[i]),replyToAskSeq:ask.seq,approvalId:id,initialHop:hop},
    sourceMessageSeq:d.seq,maxHops:g.orchestration.maxAutonomousHops,fanInEnabled:false});
  await ledger.update(taskId,undefined,t=>{
    const saved=decisionById(t,id);
    checkReview(saved,"ask_not_pending",409,undefined,meta);
    saved.queued=true;
  });
  return readResult({...d,queued:true});
}

// 仅恢复尚未占位的唯一意图。已占位的外部效果未知，必须人工核对。
export async function restoreReviewQueue(p:{
  ledger:BotGroupTaskLedger;group:BotGroupConfig;store:BotGroupStore;delivery:BotGroupDeliveryCoordinator;
  append:(msg:AppendGroupMessageInput)=>Promise<BotGroupMessage>;enabled:(botId:string)=>Promise<boolean>;
}){
  const {ledger,group,store}=p;
  const records=Object.values((await ledger.read()).tasks);
  for(const t of records){
    if(t.status!=="running") continue;
    for(const w of t.reviews??[]){
      const d=w.decision;
      if(!d || !w.ask || !t.intents.some(i=>i.intentId===d.intentId && i.status==="prepared")) continue;
      try {
        const {ask}=await store.inspectAskMessage(group.id,{seq:w.ask.seq,messageId:w.ask.id});
        const o=w.ask.options.find(v=>v.optionId===d.optionId);
        checkReview(o && ask && Array.isArray(ask.meta?.askUserOptions) &&
          (!o.to || await p.enabled(o.to)) && await p.enabled(w.owner),"member_disabled",409,undefined,{groupId:group.id,askSeq:w.ask.seq});
        const content=ask.meta.askUserOptions[o.optionIndex];
        checkReview(typeof content==="string","option_mismatch",400,undefined,{groupId:group.id,askSeq:w.ask.seq});
        await submitReview({...p,ask,click:d,content,enabled:new Set([o.to??w.owner,w.owner]),senderName:"管理员",
          settled:async(seq,reply)=>{
            await store.settlePendingAsk(group.id,{seq},{status:"resolved",resolvedBySeq:reply,resolvedReply:content,resolvedAt:d.at});
          }});
      } catch {
        await ledger.update(t.identity.taskId,undefined,task=>{
          const i=task.intents.find(i=>i.intentId===d.intentId);
          if(i?.status==="prepared"){
            i.status="uncertain";
            task.status="needs_attention";
            task.attentionReason="确认交接待核对";
          }
        });
      }
    }
  }
}

/** 按当前页引用查询热台账，不从“批准”或队列占位推断会话已接手。 */
export async function projectReviewMessages(ledger:BotGroupTaskLedger,messages:BotGroupMessage[]){
  if(!messages.some(m=>m.meta?.decisionId || m.meta?.review)) return messages;
  const {tasks}=await ledger.read();
  return messages.map(m=>{
    const meta=m.meta;
    if(!meta?.taskId || (!meta.decisionId && !meta.review)) return m;
    const t=tasks[meta.taskId];
    if(meta.review){
      const state=reviewState(t,m.id,m.seq,meta.review.workId,meta.review.revision);
      const pending=state==="pending" && meta.askUserStatus==="pending";
      const askUserStatus=state==="resolved" || meta.askUserStatus==="pending" ? state : meta.askUserStatus;
      return {...m,meta:{...meta,askUserStatus,review:{...meta.review,
        enabled:!!pending && meta.review.enabled}}};
    }
    const decision=decisionById(t,meta.decisionId);
    const i=decision && t?.intents.find(intent=>intent.intentId===decision.intentId);
    if(!i) return {...m,meta:{...meta,receiptState:"archived"}};
    const receiptState=i.status==="dispatched" ? (i.accepted?"accepted":"starting") :
      i.status==="prepared" && decision?.queued?"queued":i.status;
    return {...m,meta:{...meta,receiptState,intentId:i.intentId,acceptedAt:i.accepted?.at}};
  });
}

export async function canStartApprovedWork(ledger:BotGroupTaskLedger,group:BotGroupConfig,
  scope:DeliveryScope,target:string,enabled:(id:string)=>Promise<boolean>){
  const intentId=scope.intents[target];
  try {
    const task=await ledger.getTask(scope.taskId);
    const work=task?.reviews?.find(w=>w.decision?.id===scope.approvalId);
    const option=work?.ask?.options.find(o=>o.optionId===work.decision?.optionId);
    checkReview(task && work && option && (option.to??work.owner)===target &&
      work.decision?.intentId===intentId && await enabled(work.owner) && await enabled(target),"member_disabled",409,undefined,{groupId:group.id,askSeq:work?.ask?.seq});
    verifyTarget(task,work,group,option);
    return true;
  } catch(error) {
    if(!(error instanceof BotGroupValidationError) || error.statusCode>=500) throw error;
    await ledger.update(scope.taskId,undefined,t=>{
      const i=t.intents.find(row=>row.intentId===intentId);
      if(t.status==="running" && i?.status==="prepared"){
        i.status="failed";
        t.status="needs_attention";
        t.attentionReason="确认交接条件已变化，请重新确认";
      }
    });
    return false;
  }
}
