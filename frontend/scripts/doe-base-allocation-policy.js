// Base DOE allocations (AD-01): shared rules for the browser and the API.
//
// A Faculty member's base DOE is recorded per academic year and category as
// dated values. Teaching plus the ten non-Teaching categories of
// paws.DoeFacultyAllocation are supported. The PAWS academic year runs
// May 1 - April 30. A year's annual base is weighted by calendar days; a
// category whose dated values do not cover the whole year has no annual base
// ("Incomplete"), so missing days are never counted as zero.
(function(root,factory){
  'use strict';
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(root)root.PAWS_DOE_BASE_ALLOCATION=api;
})(typeof window==='undefined'?null:window,function(){
  'use strict';
  // AD-02: Teaching, Research and Service are the base categories. The other
  // eight are a breakdown of Teaching (parent 'teaching'): they never add to
  // the total. Rows marked legacyAdditive (an import that treated them as
  // additive) keep counting on top, so historical totals do not change.
  const CATEGORIES=Object.freeze([
    {code:'teaching',label:'Teaching',parent:null},
    {code:'clinical_teaching',label:'Clinical teaching',parent:'teaching'},
    {code:'clinical_activity_ppvm',label:'Clinical activity (PPVM)',parent:'teaching'},
    {code:'clinical_unsorted',label:'Clinical (unsorted)',parent:'teaching'},
    {code:'scholarly_activity',label:'Scholarly activity',parent:'teaching'},
    {code:'ppvm_cost_share',label:'PPVM cost share',parent:'teaching'},
    {code:'contract_admin',label:'Contract administration',parent:'teaching'},
    {code:'onboarding',label:'Onboarding',parent:'teaching'},
    {code:'other',label:'Other',parent:'teaching'},
    {code:'research',label:'Research',parent:null},
    {code:'service_admin',label:'Service',parent:null}
  ].map(Object.freeze));
  const BASE_CODES=Object.freeze(['teaching','research','service_admin']);
  const SUB_CODES=Object.freeze(CATEGORIES.filter(c=>c.parent==='teaching').map(c=>c.code));
  const CODES=new Set(CATEGORIES.map(c=>c.code));
  const DAY=86400000;
  const text=v=>String(v??'').trim();
  const round=(n,d=4)=>{const f=10**d;return Math.round((n+Number.EPSILON)*f)/f;};
  function validDate(value){
    if(!/^\d{4}-\d{2}-\d{2}$/.test(String(value||'')))return false;
    const d=new Date(value+'T00:00:00Z');
    return !Number.isNaN(d.getTime())&&d.toISOString().slice(0,10)===value;
  }
  const toMs=date=>Date.parse(date+'T00:00:00Z');
  const fromMs=ms=>new Date(ms).toISOString().slice(0,10);
  const addDays=(date,n)=>fromMs(toMs(date)+n*DAY);
  // Inclusive day count.
  const daysBetween=(start,end)=>Math.round((toMs(end)-toMs(start))/DAY)+1;
  function yearBounds(academicYear){
    const m=/^(\d{4})-(\d{2})$/.exec(text(academicYear));
    if(!m||(Number(m[1])+1)%100!==Number(m[2]))throw Object.assign(new Error('A valid Academic Year is required.'),{code:'INVALID_ACADEMIC_YEAR'});
    const start=`${m[1]}-05-01`,end=`${Number(m[1])+1}-04-30`;
    return {academicYear:text(academicYear),start,end,days:daysBetween(start,end)};
  }
  const overlaps=(a,b)=>a.effectiveFrom<=b.effectiveTo&&b.effectiveFrom<=a.effectiveTo;
  const sortRows=rows=>rows.slice().sort((a,b)=>a.effectiveFrom.localeCompare(b.effectiveFrom)||String(a.allocationId).localeCompare(String(b.allocationId)));
  // Annual base for one category: calendar-day weighted, only when the active
  // dated values cover every day of the academic year.
  function annualBase(rows,academicYear){
    const bounds=yearBounds(academicYear);
    let covered=0,weighted=0;
    for(const row of sortRows(rows.filter(r=>r.active!==false))){
      const from=row.effectiveFrom<bounds.start?bounds.start:row.effectiveFrom;
      const to=row.effectiveTo>bounds.end?bounds.end:row.effectiveTo;
      if(from>to)continue;
      const days=daysBetween(from,to);
      covered+=days;weighted+=Number(row.allocationDoe)*days;
    }
    const complete=covered===bounds.days;
    return {value:complete?round(weighted/bounds.days):null,coveredDays:covered,totalDays:bounds.days,complete,missing:covered===0};
  }
  function valueOn(rows,date){
    if(!validDate(date))return null;
    const row=rows.find(r=>r.active!==false&&r.effectiveFrom<=date&&r.effectiveTo>=date);
    return row?Number(row.allocationDoe):null;
  }
  // Validates one dated change. Returns {errors, change} with defaults applied
  // (effective dates default to the whole academic year).
  function validateChange(input,academicYear){
    const errors=[],bounds=yearBounds(academicYear);
    const categoryCode=text(input?.categoryCode);
    if(!CODES.has(categoryCode))errors.push('Choose a DOE category.');
    const raw=input?.allocationDoe;
    const value=raw===null||raw===undefined||text(raw)===''?null:Number(raw);
    if(value===null||!Number.isFinite(value)||value<0||value>100)errors.push('DOE % must be a number from 0 to 100.');
    const effectiveFrom=text(input?.effectiveFrom)||bounds.start,effectiveTo=text(input?.effectiveTo)||bounds.end;
    if(!validDate(effectiveFrom)||!validDate(effectiveTo))errors.push('Effective dates must be valid dates.');
    else{
      if(effectiveFrom>effectiveTo)errors.push('Effective from must be on or before effective to.');
      if(effectiveFrom<bounds.start||effectiveTo>bounds.end)errors.push(`Effective dates must fall within ${bounds.academicYear} (${bounds.start} to ${bounds.end}).`);
    }
    const documentReference=text(input?.documentReference);
    if(documentReference.length<3||documentReference.length>512)errors.push('A document reference is required (for example a title and date, an amendment number or a link).');
    const attachmentUrl=text(input?.attachmentUrl);
    if(attachmentUrl&&(!/^https?:\/\/\S+$/i.test(attachmentUrl)||attachmentUrl.length>1024))errors.push('Attachment link must be an http(s) link.');
    const notes=text(input?.notes);
    if(notes.length>1000)errors.push('Notes may not exceed 1000 characters.');
    return {errors,change:{categoryCode,allocationDoe:value===null?null:round(value,6),effectiveFrom,effectiveTo,documentReference,attachmentUrl:attachmentUrl||null,notes:notes||null}};
  }
  // Plans how a new dated value fits the category's active timeline. The new
  // value wins for its own dates: earlier values end the day before, later
  // values resume the day after, a value spanning both sides is split, and a
  // value entirely inside the new dates is superseded. Nothing is deleted.
  function planChange(activeRows,change){
    const ops=[];
    for(const row of sortRows(activeRows.filter(r=>r.active!==false&&r.categoryCode===change.categoryCode))){
      if(!overlaps(row,change))continue;
      const before=row.effectiveFrom<change.effectiveFrom,after=row.effectiveTo>change.effectiveTo;
      if(before&&after){
        ops.push({type:'trim',allocationId:row.allocationId,effectiveFrom:row.effectiveFrom,effectiveTo:addDays(change.effectiveFrom,-1)});
        ops.push({type:'continue',fromAllocationId:row.allocationId,effectiveFrom:addDays(change.effectiveTo,1),effectiveTo:row.effectiveTo});
      }else if(before)ops.push({type:'trim',allocationId:row.allocationId,effectiveFrom:row.effectiveFrom,effectiveTo:addDays(change.effectiveFrom,-1)});
      else if(after)ops.push({type:'trim',allocationId:row.allocationId,effectiveFrom:addDays(change.effectiveTo,1),effectiveTo:row.effectiveTo});
      else ops.push({type:'supersede',allocationId:row.allocationId});
    }
    return ops;
  }
  // Short, order-independent fingerprint of the active values for one Faculty
  // and year, so a stale page cannot overwrite someone else's change.
  function versionToken(rows){
    const s=sortRows(rows.filter(r=>r.active!==false)).map(r=>[r.allocationId,r.categoryCode,r.allocationDoe,r.effectiveFrom,r.effectiveTo,r.documentReference].join('|')).join('\n');
    let h1=0x811c9dc5,h2=0x01000193;
    for(let i=0;i<s.length;i++){const c=s.charCodeAt(i);h1=Math.imul(h1^c,16777619)>>>0;h2=Math.imul(h2^c,2246822519)>>>0;}
    return h1.toString(16).padStart(8,'0')+h2.toString(16).padStart(8,'0');
  }
  const label=code=>CATEGORIES.find(c=>c.code===code)?.label||code;
  const EPS=0.000001;
  function previousYear(academicYear){const b=yearBounds(academicYear),start=Number(b.start.slice(0,4))-1;return `${start}-${String((start+1)%100).padStart(2,'0')}`;}
  // Totals and warnings for one Faculty member and year. `values` maps each
  // category code to its annual result ({value, complete, missing, ...}) or to a
  // plain number (year-end values for carry-forward). Missing stays Missing.
  function summarize(values,fte,{legacyAdditive=[]}={}){
    const get=code=>{const v=values[code];if(v===null||v===undefined)return {value:null,missing:true,complete:false};if(typeof v==='number')return {value:v,missing:false,complete:true};return {value:v.value??null,missing:v.missing===true,complete:v.complete===true};};
    const flags=[];
    for(const code of BASE_CODES){const v=get(code);if(v.missing)flags.push({code:'MISSING',category:code,message:`${label(code)} is missing.`});else if(!v.complete)flags.push({code:'INCOMPLETE',category:code,message:`${label(code)} does not cover the whole year.`});}
    const additive=new Set(legacyAdditive);
    let breakdown=0,hasBreakdown=false,extra=0;
    for(const code of SUB_CODES){const v=get(code);if(v.value===null)continue;if(additive.has(code))extra+=v.value;else{breakdown+=v.value;hasBreakdown=true;}}
    const teaching=get('teaching').value;
    if(hasBreakdown&&teaching!==null&&breakdown>teaching+EPS)flags.push({code:'BREAKDOWN_EXCEEDS_TEACHING',category:'teaching',message:`Teaching breakdown (${round(breakdown,2)}%) is more than Teaching (${round(teaching,2)}%).`});
    const baseComplete=BASE_CODES.every(code=>get(code).complete&&get(code).value!==null);
    const total=baseComplete?round(BASE_CODES.reduce((n,code)=>n+get(code).value,0)+extra):null;
    const fteNumber=fte===null||fte===undefined||String(fte).trim()===''?null:Number(fte);
    const expected=Number.isFinite(fteNumber)?round(fteNumber*100):null;
    if(expected===null)flags.push({code:'FTE_MISSING',category:null,message:'FTE is not recorded.'});
    else if(total!==null&&Math.abs(total-expected)>EPS)flags.push({code:'TOTAL_NOT_FTE',category:null,message:`Total base DOE ${round(total,2)}% does not equal FTE × 100 (${round(expected,2)}%).`});
    return {totalDoe:total,expectedDoe:expected,teachingBreakdownDoe:hasBreakdown?round(breakdown):null,flags,valid:flags.length===0};
  }
  // Value of each category on the last day of an academic year: what a
  // "same as last year" confirmation carries forward for the whole next year.
  function yearEndValues(rows,academicYear){
    const end=yearBounds(academicYear).end,out={};
    for(const c of CATEGORIES){const v=valueOn(rows.filter(r=>r.categoryCode===c.code),end);if(v!==null)out[c.code]=v;}
    return out;
  }
  return Object.freeze({CATEGORIES,CODES,BASE_CODES,SUB_CODES,yearBounds,previousYear,validDate,addDays,daysBetween,annualBase,valueOn,validateChange,planChange,versionToken,label,round,summarize,yearEndValues});
});
