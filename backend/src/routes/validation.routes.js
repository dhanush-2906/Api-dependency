const express = require('express');
const router = express.Router();
const { requireRole } = require('../workspaceAccess');
const controller = require('../controllers/validation.controller');

router.get('/', controller.getValidation);
router.post('/reload', requireRole('admin'), controller.reloadDataset);

module.exports = router;
