'use strict';
const { test }=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {createEngine,STORAGE_KEY}=require('../frontend/scripts/multi-year-demo-model');
const {createStore}=require('../tools/pages-demo-api/store');
const {createDemoRuntime}=require('../tools/pages-demo-api/runtime');
const {connectAnnualWorkspace}=require('../tools/pages-demo-api/annual-workspace');

const owner={uid:'uid-owner',role:'owner'};
const current='2026-27', next='2027-28';

function fixture({dense=false}={}){
  const persisted=new Map();
  const storage={
    reject:false,
    getItem:key=>persisted.get(key)??null,
    setItem(key,value){
      if(this.reject&&key===STORAGE_KEY)throw Error('Testing quota exceeded');
      persisted.set(key,value);
    }
  };
  const store=createStore({autoLoadFixture:dense});
  store.annual=connectAnnualWorkspace(store,storage);
  const run=createDemoRuntime(store);
  const model=()=>createEngine({source:store.tables,readSource:()=>store.tables,storage});
  const call=(path,{body,method=body?'POST':'GET',uid=owner.uid}={})=>run(new Request('https://demo.invalid'+path,{
    method,headers:{authorization:'Bearer demo-token-'+uid,'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})
  }));
  const [course]=store.tables.courses,[first,second]=store.tables.faculty;
  return {storage,store,model,call,code:course.courseCode,first,second};
}
function session(facultyId,year,fields={}){
  return {id:randomUUID(),date:year===current?'2026-12-02':'2027-11-09',
    topic:'Synthetic annual release',sessionType:'LEC',startTime:'09:00',endTime:'10:00',
    assignments:[{facultyId,teachingRole:'Lecturer',doeCredit:6}],...fields};
}
const summary=year=>'/api/v1/dashboard/summary?academicYear='+year;
const queue=year=>'/api/v1/scheduling-tasks?academicYear='+year;
const schedule=year=>'/api/v1/sessions?view=teaching-schedule&academicYear='+year;

test('empty next year excludes the prior year from Calendar, Dashboard and Work Queue',async()=>{
  const {model,call}=fixture({dense:true});
  model().createYear(owner,next);
  assert.ok((await call(queue(current))).jsonBody.total>0);
  assert.deepEqual((await call(schedule(next))).jsonBody.sessions,[]);
  assert.equal((await call(queue(next))).jsonBody.total,0);
  const response=(await call(summary(next))).jsonBody.summary;
  assert.deepEqual([response.academicYear,response.sessionCount],[next,0]);
  assert.deepEqual((await call('/api/v1/teaching-assignments/work-queue?academicYear='+next)).jsonBody.workQueue,[]);
});

test('Working is visible to office Calendar and Work Queue, formal publication reaches Download and Dashboard',async()=>{
  const {model,call,code,first}=fixture();
  const m=model(),row=session(first.facultyId,next);
  m.createYear(owner,next);m.addCourse(owner,next,code);m.addSession(owner,next,code,row);m.finalizeCourse(owner,next,code);
  m.confirmOfficeCourse(owner,next,code,2,{confirmedOn:'2026-11-29',responsiblePerson:'Synthetic Office',method:'meeting',reference:'QA'});
  assert.deepEqual((await call(schedule(next))).jsonBody.sessions.map(s=>s.id),[row.id]);
  assert.deepEqual((await call(schedule(next),{uid:'uid-fac-001'})).jsonBody.sessions,[]);
  assert.equal((await call(summary(next))).jsonBody.summary.sessionCount,0);
  const scoped={uid:'uid-fac-001',role:'faculty',facultyId:first.facultyId};
  assert.deepEqual(m.getTeaching(scoped,next),[]);
  m.publishCourse(owner,next,code);
  assert.deepEqual((await call('/api/v1/sessions?start=2027-11-09&end=2027-11-10')).jsonBody.sessions.map(s=>s.id),[row.id]);
  assert.equal((await call(summary(next))).jsonBody.summary.sessionCount,1);
  assert.deepEqual((await call(schedule(next),{uid:'uid-fac-001'})).jsonBody.sessions.map(s=>s.id),[row.id]);
  assert.deepEqual(m.getTeaching(scoped,next).map(s=>s.id),[row.id]);
  const denied=await call('/api/v1/sessions/'+row.id,{method:'PATCH',body:{topic:'Unmanaged write'}});
  assert.deepEqual([denied.status,denied.jsonBody.error.code],[409,'USE_ANNUAL_WORKSPACE']);
});

test('a confirmed publication cannot release a different finalized Working revision',()=>{
  const {model,storage,code,first}=fixture();
  const m=model();
  m.createYear(owner,next);
  m.addCourse(owner,next,code);
  m.addSession(owner,next,code,session(first.facultyId,next));
  m.finalizeCourse(owner,next,code);
  const reviewed=m.previewPublication(owner,next,code);
  m.addSession(owner,next,code,session(first.facultyId,next,{date:'2027-11-10'}));
  m.finalizeCourse(owner,next,code);
  const before=storage.getItem(STORAGE_KEY);
  assert.throws(()=>m.publishCourse(owner,next,code,reviewed.sourceRevision),/Working revision changed after review/);
  assert.equal(storage.getItem(STORAGE_KEY),before);
  assert.deepEqual(m.getTeaching(owner,next),[]);
  const latest=m.previewPublication(owner,next,code);
  const release=m.publishCourse(owner,next,code,latest.sourceRevision);
  assert.deepEqual([release.version,release.sessions.length],[1,2]);
});

test('publication preserves unrelated DOE, and its preview matches the saved change',()=>{
  const {model,code,first,second}=fixture();
  const m=model();m.addCourse(owner,current,code);m.addSession(owner,current,code,session(first.facultyId,current));
  m.setOverride(owner,current,first.facultyId,10);
  m.finalizeCourse(owner,current,code);
  const before=m.getState().doe[current].records;
  const {publishedDoeImpact}=m.previewPublication(owner,current,code);
  assert.equal(publishedDoeImpact.length,1);
  m.publishCourse(owner,current,code);
  const after=m.getState().doe[current].records;
  assert.deepEqual(after[second.facultyId],before[second.facultyId]);
  assert.deepEqual(publishedDoeImpact[0],{before:before[first.facultyId],after:after[first.facultyId]});
  assert.deepEqual([after[first.facultyId].base,after[first.facultyId].effective],[6,10]);
});

test('separate preferences and write rollback preserve courses across workspace instances',()=>{
  const {model,storage,code,first}=fixture();
  const a=model();
  a.createYear(owner,next);
  const b=model();
  a.addCourse(owner,next,code);
  const business=storage.getItem(STORAGE_KEY);
  b.setPreferredYear(owner,current);
  assert.equal(storage.getItem(STORAGE_KEY),business);
  assert.throws(()=>b.addCourse(owner,next,code),/another tab/);
  const fresh=model();
  assert.ok(fresh.getState().annual[next][code]);
  storage.reject=true;
  assert.throws(()=>fresh.addSession(owner,next,code,session(first.facultyId,next)),/Testing quota/);
  storage.reject=false;
  fresh.setPreferredYear(owner,next);
  assert.deepEqual(fresh.getState().annual[next][code].working,[]);
  assert.deepEqual(model().getState().annual[next][code].working,[]);
});

test('09:00 to 11:00 edit survives first annual publication, with review and no lost annual additions',async()=>{
  const {model,store,call,code,first}=fixture();
  const original={...session(first.facultyId,current),courseCode:code,academicYear:current,curriculumYear:'1'};
  store.tables.sessions.push(original);
  const m=model(),added=session(first.facultyId,current,{date:'2026-12-03'});
  const legacy=await call('/api/v1/sessions/'+original.id,{method:'PATCH',body:{startTime:'11:00',endTime:'12:00'}});
  assert.equal(legacy.status,200);
  m.addSession(owner,current,code,added);m.finalizeCourse(owner,current,code);
  assert.ok(m.previewPublication(owner,current,code).issues.some(issue=>issue.code==='MAIN_CALENDAR_CHANGED'));
  assert.throws(()=>m.publishCourse(owner,current,code),/MAIN_CALENDAR_CHANGED/);
  assert.equal((await call(schedule(current))).jsonBody.sessions.find(row=>row.id===original.id).startTime,'09:00');
  assert.equal((await call('/api/v1/sessions')).jsonBody.sessions.find(row=>row.id===original.id).startTime,'11:00');
  assert.deepEqual(m.refreshMainCourse(owner,current,code),{updated:1});
  assert.throws(()=>m.publishCourse(owner,current,code),/not finalized/i);
  m.finalizeCourse(owner,current,code);m.publishCourse(owner,current,code);
  assert.equal(m.getTeaching(owner,current).find(row=>row.id===original.id).startTime,'11:00');
  const rows=(await call('/api/v1/sessions')).jsonBody.sessions;
  assert.equal(rows.find(row=>row.id===original.id).startTime,'11:00');
  assert.ok(rows.some(row=>row.id===added.id));
  assert.equal((await call('/api/v1/sessions/'+original.id,{method:'PATCH',body:{topic:'Another writer'}})).status,409);
});

test('trainees, CSV and DOE Worksheet use the requested source year',async()=>{
  const {store,call,first}=fixture({dense:true});
  const source='/api/v1/dashboard/trainees';
  assert.equal((await call(source+'?academicYear='+current)).jsonBody.total,14);
  assert.equal((await call(source+'?academicYear='+next)).jsonBody.total,0);
  const csv=await call(source+'/export?academicYear='+next);
  assert.equal(csv.status,200);
  assert.doesNotMatch(Buffer.from(csv.body).toString(),/2026-27/);
  const path='/api/v1/doe/worksheet?facultyId='+first.facultyId+'&academicYear='+next;
  assert.ok((await call(path)).jsonBody.worksheet.errors.some(row=>row.code==='SUPERVISION_DATA_UNAVAILABLE'));
  store.tables.extra.traineesByYear={[next]:[{facultyId:first.facultyId,counts:[1,0,0,0,0,0,0]}]};
  assert.equal((await call(source+'?academicYear='+next)).jsonBody.total,1);
  assert.ok((await call(path)).jsonBody.worksheet.lines.some(row=>row.sourceEntityType==='supervision_source_snapshot'&&row.reference.title.includes(next)));
});

test('pending legacy SWAP cannot apply against the shadow row after annual takeover',async()=>{
  const {store,model}=fixture({dense:true});
  const {createSwapRepository,list}=require('../tools/pages-demo-api/repos/swap');
  const swap=createSwapRepository(store);
  const request=list(store).find(row=>row.status==='pending'&&row.nextStage==='adfa'&&row.changes.replacementCandidateKey);
  const original=store.tables.sessions.find(row=>row.id===request.sessionId);
  const modelInstance=model();
  assert.ok(await swap.context({actorFirebaseUid:'uid-developer',sessionId:original.id}));
  modelInstance.addSession(owner,current,original.courseCode,session(original.assignments[0].facultyId,current,{date:'2026-12-07'}));
  modelInstance.finalizeCourse(owner,current,original.courseCode);
  modelInstance.publishCourse(owner,current,original.courseCode);
  const before=JSON.stringify(original),history=store.tables.history.length;
  await assert.rejects(swap.decide({actorFirebaseUid:'uid-developer',requestId:request.requestId,applyEnabled:true,
    payload:{expectedRevision:request.revision,decision:'approve',comment:'Synthetic',overrideReason:'Synthetic test'}}),
    {number:53010});
  assert.equal(request.status,'pending');
  assert.equal(JSON.stringify(original),before);
  assert.equal(store.tables.history.length,history);
});

test('LAB uses annual working sources for scoped editors and hides stale or unpublished details from Faculty',async()=>{
  const {store,model,call,first}=fixture();
  const labCourse=store.tables.courses.find(row=>String(row.curriculumYear)==='3');
  const original={...session(first.facultyId,current,{sessionType:'LAB',room:'Synthetic Lab',assignments:[]}),
    courseCode:labCourse.courseCode,academicYear:current,curriculumYear:'3'};
  store.tables.sessions.push(original);
  const m=model();
  m.addSession(owner,current,labCourse.courseCode,session(first.facultyId,current,{
    date:'2026-12-08',sessionType:'LAB',room:'Synthetic Lab',assignments:[{facultyId:first.facultyId,teachingRole:'Lab Primary',doeCredit:6}]
  }));
  const added=m.getState().annual[current][labCourse.courseCode].working.find(row=>row.id!==original.id);
  const context=id=>'/api/v1/lab-scheduling/context?sessionId='+id;
  assert.equal((await call(context(added.id),{uid:'uid-fac-001'})).status,404);
  assert.equal((await call(context(added.id),{uid:'uid-lab-1'})).jsonBody.scope.date,'2026-12-08');
  const draft=(await call(context(added.id))).jsonBody;
  assert.ok(draft.validation.issues.some(issue=>issue.code==='COURSE_CHANGED'||issue.code==='COURSE_UNPUBLISHED'));
  m.finalizeCourse(owner,current,labCourse.courseCode);
  m.publishCourse(owner,current,labCourse.courseCode);
  const changed=(await call(context(added.id),{uid:'uid-lab-1'})).jsonBody;
  assert.equal(changed.sourceSessions[0].start,'09:00');
  const publicRead=(await call(context(added.id),{uid:'uid-fac-001'})).jsonBody;
  assert.equal(publicRead.capabilities.canRoster,false);
  assert.equal(publicRead.draft,undefined);
  changed.draft.groups=[{id:'g1',code:'G1',members:[{id:'synthetic-student',name:'Synthetic Student'}]}];
  changed.draft.rooms=[{id:'r1',label:'Synthetic Lab',resourceKey:'synthetic-lab',subspace:'A',capacity:8}];
  const [station]=changed.draft.stations;
  station.assignedGroupIds=['g1'];
  station.runs[0]={...station.runs[0],roomId:'r1',mode:'groups',groupIds:['g1']};
  const saved=await call('/api/v1/lab-scheduling/draft',{uid:'uid-lab-1',body:{
    sessionId:added.id,expectedRevision:changed.revision,requestId:'annual-lab-draft',draft:changed.draft
  }});
  assert.equal(saved.status,200,JSON.stringify(saved.jsonBody));
  assert.equal(saved.jsonBody.validation.canPublish,true,JSON.stringify(saved.jsonBody.validation));
  const published=await call('/api/v1/lab-scheduling/publish',{uid:'uid-lab-1',body:{
    sessionId:added.id,expectedRevision:saved.jsonBody.revision,requestId:'annual-lab-publish'
  }});
  assert.equal(published.status,200,JSON.stringify(published.jsonBody));
  const visible=await call('/api/v1/lab-scheduling/public?sessionId='+added.id,{uid:'uid-fac-001'});
  assert.equal(visible.jsonBody.publication.version,1);
  assert.equal(visible.jsonBody.publication.stations[0].runs[0].studentCount,1);
  assert.doesNotMatch(JSON.stringify(visible.jsonBody),/synthetic-student|Synthetic Student/);
  assert.equal((await call('/api/v1/lab-scheduling/roster?sessionId='+added.id+'&version=1',{uid:'uid-fac-001'})).status,403);
});

test('mixed legacy bulk previews reject adopted courses without partial writes or receipts',()=>{
  const {model,store,code,first}=fixture();
  const {createScheduleWorkflow}=require('../tools/pages-demo-api/schedule-workflow');
  const legacy={...session(first.facultyId,current),courseCode:code,academicYear:current,
    curriculumYear:String(store.tables.courses[0].curriculumYear),scheduleStatus:'published',facultyRevision:0};
  store.tables.sessions.push(legacy);
  const flow=createScheduleWorkflow({store}),other=store.tables.courses[1];
  const m=model();
  m.addSession(owner,current,code,session(first.facultyId,current,{date:'2026-12-04'}));
  m.finalizeCourse(owner,current,code);
  m.publishCourse(owner,current,code);
  const rows=[store.tables.courses[0],other].map(course=>({courseNumber:course.courseCode,year:String(course.curriculumYear),date:'2026-12-05',startTime:'11:00',endTime:'12:00'}));
  const payload={rows,batchId:'synthetic-mixed',expectedRulesVersion:1};
  const before=JSON.stringify(store.tables.sessions),history=store.tables.history.length;
  assert.equal(flow.previewBulk('uid-developer',payload).invalidCount,1);
  assert.throws(()=>flow.publishBulk('uid-developer',payload),{code:'IMPORT_VALIDATION'});
  const officeRows=[{sessionId:legacy.id,facultyId:first.facultyId,expectedRevision:0,creditedHours:1,teachingRole:'Lecturer'}];
  assert.equal(flow.previewOfficeBulk(owner.uid,{office:'adfa',rows:officeRows}).errors[0].code,'SOURCE_CHANGED');
  assert.throws(()=>flow.publishOfficeBulk(owner.uid,{office:'adfa',rows:officeRows,batchId:'synthetic-office'}),{code:'IMPORT_VALIDATION'});
  assert.equal(JSON.stringify(store.tables.sessions),before);
  assert.equal(store.tables.history.length,history);
  assert.equal(flow.publishBulk('uid-developer',{...payload,rows:[rows[1]]}).createdCount,1);
});
