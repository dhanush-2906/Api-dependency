const express = require('express');
const router = express.Router();
const { requireRole } = require('../workspaceAccess');
const controller = require('../controllers/component.controller');
const crudController = require('../controllers/crud.controller');

router.get('/', controller.getAllComponents);

// CRUD mutation routes
router.post('/', requireRole('editor'), crudController.createComponent);
router.post('/reset', requireRole('admin'), crudController.resetEcosystem);
router.put('/:id', requireRole('editor'), crudController.updateComponent);
router.delete('/:id', requireRole('editor'), crudController.deleteComponent);

// Read-only detail routes
router.get('/:id', controller.getComponentById);
router.get('/:id/upstream', controller.getUpstream);
router.get('/:id/downstream', controller.getDownstream);

module.exports = router;
