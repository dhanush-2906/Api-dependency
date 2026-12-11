const audit = require('../accounts/audit');
const datasetService = require('../services/dataset.service');

function getValidation(req, res, next) {
  try {
    const report = datasetService.getValidationReport();
    res.json({
      success: true,
      data: report
    });
  } catch (err) {
    next(err);
  }
}

function reloadDataset(req, res, next) {
  try {
    const summary = audit.change(req.actor, 'topology.seed.reloaded', 'Live workspace', () => datasetService.initialize());
    res.json({
      success: true,
      message: 'Dataset reloaded successfully',
      data: summary
    });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getValidation,
  reloadDataset
};
