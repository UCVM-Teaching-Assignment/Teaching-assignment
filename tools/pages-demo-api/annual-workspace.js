'use strict';
const { STORAGE_KEY, projectSchedule, ownsCourse } = require('../../frontend/scripts/multi-year-demo-model');

function connectAnnualWorkspace(store, storage) {
  let cached, snapshot;
  function read() {
    const serialized = storage.getItem(STORAGE_KEY);
    if (serialized !== cached) {
      const value = serialized && JSON.parse(serialized);
      snapshot = value?.version === 1 ? value : null;
      cached = serialized;
    }
    return snapshot;
  }
  const phase = year => read()?.years?.[year]?.status;
  return {
    snapshot:read,
    years: () => Object.keys(read()?.years ?? {}),
    phase,
    rows(options) { return projectSchedule(store.tables, read(), options); },
    owns(year, code) { return ownsCourse(year, read()?.annual?.[year]?.[String(code ?? '').toUpperCase()]); },
    readOnly(year, code) { return phase(year) === 'archived' || this.owns(year, code); }
  };
}

module.exports = { connectAnnualWorkspace };
