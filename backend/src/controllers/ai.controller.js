/**
 * AI Copilot Express Controller
 * Handles /api/ai/chat, /api/ai/execute, and /api/ai/suggestions
 */

const audit = require('../accounts/audit');
const { permits } = require('../workspaceAccess');
const { liveRevision, assertRevision } = require('../reviews/liveRevision');
const aiService = require('../services/ai/ai.service');

async function handleChat(req, res, next) {
  try {
    const { message, history, selectedComponentId, activeAnalysis } = req.body;
    const revision = liveRevision();
    let response = await aiService.processChat({
      message,
      history,
      selectedComponentId,
      activeAnalysis
    });

    if (response.type === 'MUTATION_PREVIEW') {
      response = permits(req.actor, 'editor')
        ? { ...response, revision }
        : { type: 'TEXT', text: 'Ask an editor or administrator to make this topology change.' };
    }
    res.json({
      success: true,
      data: response
    });
  } catch (err) {
    next(err);
  }
}

async function handleExecute(req, res, next) {
  try {
    const { operation, payload, revision } = req.body;
    if (!operation || !payload) {
      return res.status(400).json({
        success: false,
        error: 'Missing required fields: operation and payload.'
      });
    }

    assertRevision(revision);
    const result = audit.change(req.actor, 'copilot.' + operation, payload.id || payload.name,
      () => aiService.executeMutation({ operation, payload }));
    res.json({
      success: true,
      data: result
    });
  } catch (err) {
    next(err);
  }
}

async function handleSuggestions(req, res, next) {
  try {
    const { selectedComponentId } = req.query;
    const suggestions = aiService.getSuggestions(selectedComponentId);
    res.json({
      success: true,
      data: suggestions
    });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  handleChat,
  handleExecute,
  handleSuggestions
};
