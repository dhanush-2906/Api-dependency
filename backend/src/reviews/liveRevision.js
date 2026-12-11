const dataset = require('../services/dataset.service');
const { revision } = require('./compare');

function liveRevision() {
  return revision(dataset.getGraph().toJSON());
}

function assertRevision(expected) {
  if (expected !== undefined && expected !== liveRevision()) {
    throw Object.assign(new Error('The workspace changed. Refresh the component before trying again.'), { status: 409 });
  }
}

module.exports = { liveRevision, assertRevision };
