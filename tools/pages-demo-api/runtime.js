'use strict';
// Frontend Demo PAWS runtime: the real server API code from server/src, wired
// to in-memory repositories instead of SQL. Mirrors server/src/runtime/
// swa-sql-runtime.js so routes, validation, roles and responses match Beta.
const { createDataApi } = require('../../server/src/data/data-api');
const { createSwaFunctions } = require('../../server/src/runtime/swa-functions');
const { createDashboardApi } = require('../../server/src/data/dashboard-api');
const { createDashboardFunctions } = require('../../server/src/runtime/swa-dashboard-functions');
const repos = require('./repos/index.js');
const { isReadOnlyAdministrator, restrictAdministratorRequest, restrictAdministratorResponse } = require('./administrator-access');

const { canonicalAcademicYear } = require('../../server/src/data/academic-year');
const PROJECT = 'pages-demo';
const ALL_WRITES = new Proxy({}, { get: (_, key) => key === 'then' ? undefined : true });

// Any area not yet backed by demo data answers like a temporarily unavailable
// service rather than throwing out of the API layer.
function pending(area) {
  return new Proxy({}, { get: (_, key) => key === 'then' ? undefined : async () => { throw Object.assign(new Error(`${area} is not available in the Frontend Demo yet.`), { code: 'DEMO_AREA_PENDING' }); } });
}

function verifyDemoToken(token) {
  const match = /^demo-token-(.+)$/.exec(String(token || ''));
  if (!match) throw Object.assign(new Error('Authentication required'), { status: 401 });
  return { uid: match[1], aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}` };
}

function createDemoRuntime(store) {
  const r = repos.create(store, { pending });
  const verify = async token => verifyDemoToken(token);
  const findUser = r.users.findByUid;
  const writeGates = ALL_WRITES;
  const routes = require('./routes.js').compose({ store, r, verify, findUser, writeGates, pending });
  const schedulingWorkflow = require('./schedule-workflow-routes').createScheduleWorkflowRoutes({store,verify,findUser});
  const labScheduling = require('./lab-scheduling-routes').createLabRoutes({
    store, verify, findUser,
    calculateDoe: require('../../server/src/domain/doe-calculator').resolveTeachingDoe
  });
  const timetable = createSwaFunctions({ api: createDataApi({
    verifyToken: verify, findUser,
    listSessions: r.sessions.list, updateSession: r.sessions.updateExisting, createSession: r.sessions.createNew,
    createSessionBatch: r.sessions.createBatch, replaceSessionAssignments: r.sessions.replaceAssignments,
    recalculateSessionDoe: routes.recalculateSessionDoe, health: async () => true, writeGates
  }) });
  // The Demo can show the shared synthetic curriculum. The ordinary sessions
  // route retains self scope, and this read identifies only the signed-in
  // viewer's assignments for My Teaching.
  function scopedTeachingSchedule(academicYear) {
    return createSwaFunctions({api:createDataApi({
      verifyToken:verify,findUser,
      listSessions:({facultyId:viewerFacultyId,...range})=>r.sessions.list({
        ...range,academicYear,viewerFacultyId,working:range.includeAssignmentTargets
      })
    })});
  }
  const dashboardRoutes = createDashboardFunctions({
    traineeApi: routes.traineeApi,
    api: createDashboardApi({ verifyToken: verify, findUser, repository: r.dashboard, writeRepository: { ...r.afcWrite, ...r.facultyAdmin }, writeGates })
  });
  const route = async request => {
    const { pathname, searchParams } = new URL(request.url);
    if (pathname==='/api/v1/sessions'&&request.method==='GET'&&searchParams.get('view')==='teaching-schedule') {
      let year=null;
      if(searchParams.has('academicYear')) {
        try { year=canonicalAcademicYear(searchParams.get('academicYear')); }
        catch (_) { return {status:400,jsonBody:{error:{code:'INVALID_YEAR',message:'Choose a valid academic year.'}}}; }
      }
      return scopedTeachingSchedule(year)(request);
    }
    if (pathname === '/api/v1/schedule-workflow' || pathname.startsWith('/api/v1/schedule-workflow/')) return schedulingWorkflow(request);
    if (pathname === '/api/v1/lab-scheduling' || pathname.startsWith('/api/v1/lab-scheduling/')) return labScheduling(request);
    const special = await routes.handle(pathname, request);
    if (special) return special;
    if (pathname.startsWith('/api/v1/dashboard/')) return dashboardRoutes(request);
    return timetable(request);
  };
  return async request => {
    const token = String(request.headers.get('authorization') || '').replace(/^Bearer /i, '');
    // Let the normal route handle missing or invalid identities.
    const uid = /^demo-token-(.+)$/.exec(token)?.[1];
    const actor = uid ? await findUser(uid) : null;
    if (!actor?.active || actor.mustChangePassword || !isReadOnlyAdministrator(actor.baseRole)) return route(request);

    const pathname = new URL(request.url).pathname.replace(/\/+$/, '');
    const denied = await restrictAdministratorRequest(request, pathname);
    if (denied) return denied;
    return restrictAdministratorResponse(pathname, await route(request));
  };
}

module.exports = { createDemoRuntime, verifyDemoToken, PROJECT };
