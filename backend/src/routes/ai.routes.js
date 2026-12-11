/**
 * AI Copilot Routes
 * Mounted at /api/ai
 */

const express = require('express');
const router = express.Router();
const { requireRole } = require('../workspaceAccess');
const { describeGraph } = require('../services/ai/describeGraph');
const proposals = require('../reviews/proposals');
const { text } = require('../reviews/topology');
const controller = require('../controllers/ai.controller');

router.post('/chat', controller.handleChat);
router.post('/execute', requireRole('editor'), controller.handleExecute);
router.post('/graph/preview', requireRole('editor'), async (req, res, next) => {
  try {
    const result = await describeGraph(req.body.description);
    res.json({ success: true, data: { ...result, id: proposals.remember(req.actor, result.graph) } });
  } catch (error) { next(error); }
});
router.post('/graph/draft', requireRole('editor'), (req, res, next) => {
  try {
    const graph = proposals.saveDraft(req.actor, text(req.body.id, 'Proposal ID'), text(req.body.name, 'Draft name'));
    res.json({ success: true, data: graph });
  } catch (error) { next(error); }
});
router.get('/suggestions', controller.handleSuggestions);

module.exports = router;
