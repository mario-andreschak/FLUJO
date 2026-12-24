import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startOwnedCodexAppServer, assertCodexOwnedProcessRegistration, probeCodexOwnedProcessRegistration, type CodexOwnedProcessRegistration } from '@/backend/services/model/adapters/codexAppServerProcess';
import { probeRuntimeProcessIdentity, _setPersonaRuntimeLockProcessBirthProbeForTests } from '@/backend/services/enduringAgents/runtimeLock';
import { waitForCalls, waitUntil } from '../helpers/waitFor';
let uncertainProbe=false;
let birthReads=0,lastBirthPid=0;
jest.mock('@/backend/services/enduringAgents/runtimeLock',()=>{
  const actual=jest.requireActual<typeof import('@/backend/services/enduringAgents/runtimeLock')>('@/backend/services/enduringAgents/runtimeLock');
  return {...actual,probeRuntimeProcessIdentity:async(identity:Parameters<typeof actual.probeRuntimeProcessIdentity>[0])=>
    uncertainProbe?false:actual.probeRuntimeProcessIdentity(identity),captureRuntimeChildIdentity:async(pid:number)=>{
    birthReads++;lastBirthPid=pid;
    return actual.captureRuntimeChildIdentity(pid);
  }};
});

// A real child process exercises wire ordering and exit/close ownership. This
// deterministic fixture performs no provider execution and uses no credentials.
const fixture = `
const fs=require('node:fs'),readline=require('node:readline');
const log=process.argv[1], mode=process.argv[2];
setInterval(()=>{},1000);
if(mode==='pre-admission'){
  const tick=setInterval(()=>{if(fs.existsSync(log+'.trigger')){
    clearInterval(tick);process.stdout.write(JSON.stringify({method:'unsolicited',params:{private:'must not publish'}})+'\\n');
  }},5);
}
const startHelper=(holdsOutput,script='setInterval(()=>{},1000)')=>require('node:child_process').spawn(process.execPath,['-e',script],
  {stdio:holdsOutput?['ignore','inherit','inherit']:'ignore',detached:process.platform==='win32'}).pid;
process.stdin.on('end',()=>process.exit(0));
readline.createInterface({input:process.stdin}).on('line',line=>{
  fs.appendFileSync(log,line+'\\n');
  const m=JSON.parse(line);if(m.id===undefined || m.method===undefined)return;
  if(mode==='compaction' && m.method==='thread/compact/start'){
    const params={threadId:m.params.threadId,turnId:'compact-1',item:{id:'item-compact-1',type:'contextCompaction'}};
    process.stdout.write(JSON.stringify({id:m.id,result:{}})+'\\n'+
      JSON.stringify({method:'item/started',params})+'\\n'+
      JSON.stringify({method:'item/completed',params})+'\\n'+
      JSON.stringify({method:'turn/completed',params:{threadId:m.params.threadId,turn:{id:'compact-1',status:'completed'}}})+'\\n');return;
  }
  if(mode==='incoming-terminal' && m.method==='turn/interrupt'){
    process.stdout.write(JSON.stringify({id:m.id,result:{}})+'\\n'+JSON.stringify({method:'turn/completed',params:{threadId:'thread-1',turn:{id:'turn-1',status:'interrupted'}}})+'\\n');return;
  }
  if(mode==='incoming' || mode==='incoming-resolved' || mode==='incoming-terminal'){
    process.stdout.write(JSON.stringify({id:m.id,result:{}})+'\\n'+JSON.stringify({id:'input-1',method:'item/tool/requestUserInput',params:{threadId:'thread-1',turnId:'turn-1',questions:[]}})+'\\n'+
      (mode==='incoming-resolved' ? JSON.stringify({method:'serverRequest/resolved',params:{threadId:'thread-1',requestId:'input-1'}})+'\\n' : ''));return;
  }
  // Like Codex's own helpers (git): on Windows outside Node's kill-on-close
  // job, on POSIX in the same process group.
  if(mode.startsWith('helper') && m.method==='initialize'){
    process.stdout.write(JSON.stringify({id:m.id,result:{helperPid:startHelper(mode!=='helper',mode==='helper-writing-output'?'setInterval(()=>console.log({}),1)':undefined)}})+'\\n');return;
  }
  if(mode.startsWith('last-words')){
    if(mode==='last-words-with-helper')startHelper(true);
    process.stdout.write(JSON.stringify({id:m.id,result:{}})+'\\n'+Array.from({length:200},(_,line)=>
      JSON.stringify({method:'last',params:{line,text:'x'.repeat(1000)}})+'\\n').join(''),()=>process.exit(0));return;
  }
  if(mode==='big'){
    process.stdout.write(JSON.stringify({method:'big',params:{text:'x'.repeat(20*1024*1024)}})+'\\n'+JSON.stringify({id:m.id,result:{}})+'\\n');return;
  }
  if(mode==='many-requests' && m.method==='initialize'){
    process.stdout.write(Array.from({length:20},(_,index)=>JSON.stringify({id:'ask-'+index,method:'item/tool/call',params:{index}})+'\\n').join('')+
      JSON.stringify({id:m.id,result:{}})+'\\n');return;
  }
  if(mode==='silent')return;
  if(mode==='malformed'){process.stdout.write('{invalid\\n');return;}
  if(mode==='unknown'){process.stdout.write(JSON.stringify({id:m.id+100,result:{}})+'\\n');return;}
  if(mode==='dualerror'){process.stdout.write(JSON.stringify({id:m.id,result:{},error:{code:-32600,message:'invalid'}})+'\\n');return;}
  if(mode==='bareerror'){process.stdout.write(JSON.stringify({id:m.id,error:{code:-32600}})+'\\n');return;}
  if(mode==='coalesced'){
    process.stdout.write(JSON.stringify({id:m.id,result:{method:m.method}})+'\\n'+
      JSON.stringify({method:'first',params:{}})+'\\n'+JSON.stringify({method:'second',params:{}})+'\\n');return;
  }
  process.stdout.write(JSON.stringify({id:m.id,result:{method:m.method}})+'\\n');
});`;
let root: string;
const children: Array<Awaited<ReturnType<typeof startOwnedCodexAppServer>>> = [];
const registrations: CodexOwnedProcessRegistration[] = [];
beforeEach(async()=>{uncertainProbe=false;birthReads=0;lastBirthPid=0;root=await fs.mkdtemp(path.join(os.tmpdir(),'codex-owned-process-'));});
afterEach(async()=>{
  _setPersonaRuntimeLockProcessBirthProbeForTests();
  const stopped=await Promise.allSettled(children.splice(0).map(child=>child.stop()));
  try {
    for(const registration of registrations.splice(0)){registration.requestStop();await registration.close;}
  } finally {
    if(path.dirname(path.resolve(root))!==path.resolve(os.tmpdir()) || !path.basename(root).startsWith('codex-owned-process-'))throw new Error('Unexpected fixture cleanup path');
    await fs.rm(root,{recursive:true,force:true});
  }
  const failures=stopped.filter((result): result is PromiseRejectedResult=>result.status==='rejected');
  if(failures.length)throw new AggregateError(failures.map(result=>result.reason),'Owned process cleanup failed');
});

it('refuses unsolicited incoming notifications during pending owner admission',async()=>{
  const notification=jest.fn();
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const running=startOwnedCodexAppServer({...options('pre-admission'),onNotification:notification,
    register:async registration=>{
      registrations.push(registration);
      await fs.writeFile(path.join(root,'wire.jsonl.trigger'),'ready');
      await gate;
    }});
  try {
    await expect(running).rejects.toThrow('unavailable');
    expect(notification).not.toHaveBeenCalled();
    expect(await wire()).toBe('');
    await registrations[0].exit;await registrations[0].close;
  } finally {release();}
});

it.each(['throw','stop','abort'])('stops coalesced incoming callbacks immediately after %s',async refusal=>{
  const controller=new AbortController();
  const methods:string[]=[];
  const child=await startOwnedCodexAppServer({...options('coalesced'),signal:controller.signal,
    onNotification:message=>{
      methods.push(message.method!);
      if(refusal==='throw')throw new Error('Source callback refused');
      if(refusal==='stop')registrations[0].requestStop();
      if(refusal==='abort')controller.abort();
    }});
  children.push(child);
  await child.request('initialize',{});
  await child.registration.exit;await child.registration.close;
  expect(methods).toEqual(['first']);
});
function options(mode='normal') {
  const owner={};
  // Explicit minimal environment: fixture tests never inherit account state.
  const env: NodeJS.ProcessEnv={NODE_ENV:'production'};
  for(const key of ['SystemRoot','SYSTEMROOT','WINDIR','PATH','Path'])if(process.env[key])env[key]=process.env[key];
  return {executable:process.execPath,args:['-e',fixture,path.join(root,'wire.jsonl'),mode],env,cwd:root,owner,
    onNotification:()=>{},register:async(registration: CodexOwnedProcessRegistration)=>{registrations.push(registration);}};
}
async function wire() {return fs.readFile(path.join(root,'wire.jsonl'),'utf8').catch(error=>{if(error.code==='ENOENT')return '';throw error;});}

it('retains only the same owned original with positive OS identity and refuses uncertainty or closure',async()=>{
  const input=options();const child=await startOwnedCodexAppServer(input);children.push(child);
  expect(await probeCodexOwnedProcessRegistration(child.registration,input.owner)).toBe(child.registration);
  expect(await probeRuntimeProcessIdentity({...child.registration.identity,processBirthMarkerV2:'invalid'})).toBe(false);
  uncertainProbe=true;expect(await probeCodexOwnedProcessRegistration(child.registration,input.owner)).toBeNull();
  uncertainProbe=false;
  await expect(probeCodexOwnedProcessRegistration({...child.registration},input.owner)).rejects.toThrow('mismatched');
  await expect(probeCodexOwnedProcessRegistration(child.registration,{})).rejects.toThrow('mismatched');
  await child.stop();expect(await probeCodexOwnedProcessRegistration(child.registration,input.owner)).toBeNull();
});

it('uses the shared startup warmup on the same child before any wire input',async()=>{
  const observations=jest.fn().mockResolvedValueOnce(null).mockResolvedValue('win32-v2:638927322190000000');
  _setPersonaRuntimeLockProcessBirthProbeForTests(observations);
  const child=await startOwnedCodexAppServer(options());children.push(child);
  expect(birthReads).toBe(1);expect(observations.mock.calls).toEqual([[lastBirthPid],[lastBirthPid]]);
  expect(child.registration.identity.pid).toBe(lastBirthPid);
  expect(child.registration.identity.processBirthMarkerV2).toBeDefined();expect(await wire()).toBe('');
});
it('does not multiply exhausted startup probes and closes without registration or input',async()=>{
  const observations=jest.fn().mockResolvedValue(null);
  _setPersonaRuntimeLockProcessBirthProbeForTests(observations);
  await expect(startOwnedCodexAppServer(options())).rejects.toThrow('Child process birth identity is unavailable');
  expect(observations.mock.calls).toEqual([[lastBirthPid],[lastBirthPid],[lastBirthPid]]);
  expect(birthReads).toBe(1);expect(registrations).toHaveLength(0);expect(await wire()).toBe('');
  expect(()=>process.kill(lastBirthPid,0)).toThrow();
});

it('keeps native/default admission requests refused without an input callback',async()=>{
  const child=await startOwnedCodexAppServer(options('incoming'));children.push(child);
  await child.request('initialize',{});
  await waitUntil(async()=>(await wire()).includes('input-1'));
  expect((await wire()).trim().split('\n').map(line=>JSON.parse(line)).at(-1)).toEqual({id:'input-1',error:{code:-32601,message:'Server action is not authorized by this transport'}});
});

it('responds once through the explicitly installed ordinary input callback',async()=>{
  let accepted!:()=>void;const seen=new Promise<void>(resolve=>{accepted=resolve;});
  const callback=jest.fn(async()=>{accepted();return {answers:{choice:{answers:['Blue']}}};});
  const child=await startOwnedCodexAppServer({...options('incoming'),onRequest:callback});children.push(child);
  await child.request('initialize',{});await seen;
  await waitUntil(async()=>(await wire()).includes('input-1'));
  expect(callback).toHaveBeenCalledTimes(1);
  expect((await wire()).trim().split('\n').map(line=>JSON.parse(line)).at(-1)).toEqual({id:'input-1',result:{answers:{choice:{answers:['Blue']}}}});
});

it('reads a message of any size this computer can hold',async()=>{
  const sizes:number[]=[];
  const child=await startOwnedCodexAppServer({...options('big'),onNotification:message=>{sizes.push((message.params as {text:string}).text.length);}});
  children.push(child);
  await expect(child.request('initialize',{})).resolves.toEqual({});
  expect(sizes).toEqual([20*1024*1024]);
},60_000);

it('answers every one of many requests, and one it cannot answer ends nothing',async()=>{
  const callback=jest.fn(async(request:{params:unknown})=>{
    if((request.params as {index:number}).index===3)throw new Error('private details');
    return {success:true};
  });
  const child=await startOwnedCodexAppServer({...options('many-requests'),onRequest:callback});children.push(child);
  await child.request('initialize',{});
  const answers=async()=>(await wire()).trim().split('\n').map(line=>JSON.parse(line)).filter(message=>typeof message.id==='string');
  await waitUntil(async()=>(await answers()).length>=20);
  await expect(child.request('thread/start',{})).resolves.toBeDefined();
  expect((await answers()).map(answer=>answer.id).sort()).toEqual(Array.from({length:20},(_,index)=>'ask-'+index).sort());
  expect((await answers()).find(answer=>answer.id==='ask-3')).toEqual({id:'ask-3',error:{code:-32603,message:'FLUJO could not answer this request.'}});
});

it('does not dispatch or answer an input already cleared in the same frame batch',async()=>{
  const callback=jest.fn(async()=>({answers:{}}));
  const notification=jest.fn();
  const child=await startOwnedCodexAppServer({...options('incoming-resolved'),onRequest:callback,onNotification:notification});children.push(child);
  await child.request('initialize',{});
  await waitForCalls(notification);
  expect(notification).toHaveBeenCalledWith(expect.objectContaining({method:'serverRequest/resolved'}));
  // A round trip: anything FLUJO wrote for input-1 reaches the child before this request does.
  await child.request('initialize',{});
  expect(callback).not.toHaveBeenCalled();
  expect((await wire()).trim().split('\n').map(line=>JSON.parse(line).method)).toEqual(['initialize','initialize']);
});

it('aborts a deferred matching input on terminal arrival and never writes its stale answer',async()=>{
  let started!:()=>void;const seen=new Promise<void>(resolve=>{started=resolve;});
  const callback=jest.fn(async(_request,signal:AbortSignal)=>{
    started();await new Promise<void>(resolve=>signal.addEventListener('abort',()=>resolve(),{once:true}));
    return {answers:{choice:{answers:['Blue']}}};
  });
  const child=await startOwnedCodexAppServer({...options('incoming-terminal'),onRequest:callback});children.push(child);
  await child.request('initialize',{});await seen;
  await child.request('turn/interrupt',{threadId:'thread-1',turnId:'turn-1'});
  await waitUntil(()=>callback.mock.calls[0][1].aborted);
  // The callback now returns its stale answer; a second round trip shows whether FLUJO wrote it.
  await callback.mock.results[0].value;
  await child.request('turn/interrupt',{threadId:'thread-1',turnId:'turn-1'});
  expect(callback.mock.calls[0][1].aborted).toBe(true);
  expect((await wire()).trim().split('\n').map(line=>JSON.parse(line)).some(message=>message.id==='input-1')).toBe(false);
});

it('registers the born child before writing and brands it for only its owner',async()=>{
  let release!:()=>void,registered!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const seen=new Promise<void>(resolve=>{registered=resolve;});
  const input=options();
  const running=startOwnedCodexAppServer({...input,register:async registration=>{
    registrations.push(registration);registered();await gate;
  }});
  await seen;
  expect(await wire()).toBe('');
  const registration=registrations[0];
  assertCodexOwnedProcessRegistration(registration,input.owner);
  expect(()=>assertCodexOwnedProcessRegistration({...registration},input.owner)).toThrow('mismatched');
  expect(()=>assertCodexOwnedProcessRegistration(registration,{})).toThrow('mismatched');
  release();const child=await running;children.push(child);
  expect(await child.request('initialize',{})).toEqual({method:'initialize'});
  await child.stop();
  expect(await registration.exit).toEqual({code:0,signal:null});
  await registration.close;
  expect(JSON.parse((await wire()).trim()).method).toBe('initialize');
});

it('a forced stop also ends the helpers Codex started, so cancelling leaves no orphan process',async()=>{
  const child=await startOwnedCodexAppServer(options('helper'));children.push(child);
  const {helperPid}=await child.request('initialize',{}) as {helperPid:number};
  expect(()=>process.kill(helperPid,0)).not.toThrow();
  child.registration.requestStop();
  await child.registration.close;
  await waitUntil(()=>{try{process.kill(helperPid,0);return false;}catch{return true;}},{waitingFor:'the helper process to end'});
  expect(()=>process.kill(helperPid,0)).toThrow();
});

const running=(pid:number)=>{try{process.kill(pid,0);return true;}catch{return false;}};
it.each(['helper','helper-holding-output','helper-writing-output'])('a normal stop ends at once and the %s Codex left running is ended behind it',async mode=>{
  const child=await startOwnedCodexAppServer(options(mode));children.push(child);
  const {helperPid}=await child.request('initialize',{}) as {helperPid:number};
  expect(running(helperPid)).toBe(true);
  try {
    const exit=child.registration.exit.then(()=>performance.now());
    await child.stop();
    expect(performance.now()-await exit).toBeLessThan(5_000);
    expect(await child.registration.exit).toEqual({code:0,signal:null});
<<<<<<< HEAD
    await waitUntil(()=>!running(),{waitingFor:'the helper process to end'});
  } finally {if(running())process.kill(helperPid,'SIGKILL');}
});
=======
    await child.registration.close;
    expect(running(helperPid)).toBe(false);
  } finally {if(running(helperPid))process.kill(helperPid,'SIGKILL');}
},60_000);

it('a helper that holds the output of a Codex that ended by itself does not hold up the end of the connection',async()=>{
  const child=await startOwnedCodexAppServer(options('helper-holding-output'));children.push(child);
  const {helperPid}=await child.request('initialize',{}) as {helperPid:number};
  try {
    process.kill(child.registration.identity.pid,'SIGKILL');
    await child.registration.exit;
    const waited=performance.now();
    await child.registration.ended;
    expect(performance.now()-waited).toBeLessThan(5_000);
    await child.registration.close;
    expect(running(helperPid)).toBe(false);
  } finally {if(running(helperPid))process.kill(helperPid,'SIGKILL');}
},60_000);

it.each(['last-words','last-words-with-helper'])('reads everything Codex wrote before it ended (%s)',async mode=>{
  const lines:unknown[]=[];
  const child=await startOwnedCodexAppServer({...options(mode),onNotification:message=>{lines.push((message.params as {line:number}).line);}});
  children.push(child);
  await child.request('initialize',{});
  await child.registration.ended;
  expect(lines).toEqual(Array.from({length:200},(_,line)=>line));
  await child.registration.close;
},60_000);
>>>>>>> origin/main

it.each(['program','working folder'])('fails at once with the real error when the %s Codex needs is missing',async missing=>{
  const input=options();const register=jest.fn(async()=>{});
  const place=missing==='program'?{executable:path.join(root,'missing-codex')}:{cwd:path.join(root,'missing-folder')};
  await expect(startOwnedCodexAppServer({...input,...place,register})).rejects.toMatchObject({code:'ENOENT'});
  expect(register).not.toHaveBeenCalled();
},10_000);

it('closes the original child when registration fails without any wire input',async()=>{
  const input=options();
  await expect(startOwnedCodexAppServer({...input,register:async registration=>{
    registrations.push(registration);throw new Error('Owner admission denied');
  }})).rejects.toThrow('Owner admission denied');
  await registrations[0].exit;await registrations[0].close;
  expect(await wire()).toBe('');
});

it('kills the child during pending admission and refuses dispatch after abort',async()=>{
  const controller=new AbortController();let release!:()=>void,registered!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const seen=new Promise<void>(resolve=>{registered=resolve;});
  const running=startOwnedCodexAppServer({...options(),signal:controller.signal,register:async registration=>{
    registrations.push(registration);registered();await gate;
  }});
  const rejection=expect(running).rejects.toThrow('unavailable');
  await seen;controller.abort();
  await registrations[0].exit;await registrations[0].close;
  expect(await wire()).toBe('');release();await rejection;
});

it('bounds stalled admission while retaining separate exit and close evidence',async()=>{
  await expect(startOwnedCodexAppServer({...options(),admissionTimeoutMs:50,register:async registration=>{
    registrations.push(registration);await new Promise<void>(()=>{});
  }})).rejects.toThrow('unavailable');
  await registrations[0].exit;await registrations[0].close;
  expect(await wire()).toBe('');
});

it.each(['malformed','unknown','dualerror','bareerror'])('rejects %s responses and confirms owned process closure',async mode=>{
  const child=await startOwnedCodexAppServer(options(mode));children.push(child);
  await expect(child.request('initialize',{})).rejects.toThrow('unavailable');
  await child.registration.exit;await child.registration.close;
});

it('bounds a silent request and refuses methods outside the admitted protocol',async()=>{
  const child=await startOwnedCodexAppServer(options('silent'));children.push(child);
  await expect(child.request('account/login/start',{})).rejects.toThrow('unavailable');
  expect(await wire()).toBe('');
  await expect(child.request('initialize',{},50)).rejects.toThrow('unavailable');
  await child.registration.exit;await child.registration.close;
});

it('admits native compaction and preserves its typed completion lifecycle on the owned child',async()=>{
  const notifications:Array<{method?:string;params?:unknown}>=[];
  let complete!:()=>void;
  const completed=new Promise<void>(resolve=>{complete=resolve;});
  const child=await startOwnedCodexAppServer({...options('compaction'),onNotification:message=>{
    notifications.push(message);
    if(message.method==='turn/completed')complete();
  }});children.push(child);
  await child.request('initialize',{});
  await expect(child.request('thread/compact/start',{threadId:'thread-1'})).resolves.toEqual({});
  await completed;
  expect(notifications.map(message=>message.method)).toEqual(['item/started','item/completed','turn/completed']);
  expect(notifications[1].params).toEqual({threadId:'thread-1',turnId:'compact-1',item:{id:'item-compact-1',type:'contextCompaction'}});
  const requests=(await wire()).trim().split('\n').map(line=>JSON.parse(line));
  expect(requests.at(-1)).toMatchObject({method:'thread/compact/start',params:{threadId:'thread-1'}});
  await child.stop();
  await child.registration.close;
});
