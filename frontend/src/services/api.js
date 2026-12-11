import axios from 'axios';

const API_BASE = import.meta.env.VITE_API_URL
  ? `${import.meta.env.VITE_API_URL}/api`
  : '/api';

const client = axios.create({
  baseURL: API_BASE,
  timeout: 20000,
  headers: {
    'Content-Type': 'application/json'
  }
});

export const getHealth = async () => {
  const res = await client.get('/health');
  return res.data;
};

export const getComponents = async (type = null) => {
  const res = await client.get('/components', {
    params: type && type !== 'ALL' ? { type } : {}
  });
  return res.data.data;
};

export const getComponentById = async (id) => {
  const res = await client.get(`/components/${id}`);
  return res.data.data;
};

export const getGraphData = async () => {
  const res = await client.get('/graph');
  return res.data.data;
};

export const getMetrics = async () => {
  const res = await client.get('/metrics');
  return res.data.data;
};

export const getValidationReport = async () => {
  const res = await client.get('/validation');
  return res.data.data;
};

export const simulateFailure = async (componentId) => {
  const res = Array.isArray(componentId)
    ? await client.post('/impact/failure', { componentIds: componentId })
    : await client.get(`/impact/failure/${componentId}`);
  return res.data.data;
};

export const analyzeChangeImpact = async (componentId) => {
  const res = await client.get(`/impact/change/${componentId}`);
  return res.data.data;
};

// ─── Ecosystem Management CRUD ──────────────────────────────────────────────

export const createComponent = async (data) => {
  const res = await client.post('/components', data);
  return res.data.data;
};

export const updateComponent = async (id, data, revision) => {
  const res = await client.put(`/components/${id}`, data, { headers: { "X-Topology-Revision": revision } });
  return res.data.data;
};

export const deleteComponent = async (id, revision) => {
  const res = await client.delete(`/components/${id}`, { headers: { "X-Topology-Revision": revision } });
  return res.data;
};

export const resetEcosystem = async () => {
  const res = await client.post('/components/reset');
  return res.data.data;
};

// ─── AI Architecture Copilot ─────────────────────────────────────────────────

export const sendAiChat = async ({ message, history = [], selectedComponentId = null, activeAnalysis = null }) => {
  const res = await client.post('/ai/chat', {
    message,
    history,
    selectedComponentId,
    activeAnalysis
  });
  return res.data.data;
};

export const executeAiMutation = async ({ operation, payload, revision }) => {
  const res = await client.post('/ai/execute', {
    operation,
    payload,
    revision
  });
  return res.data.data;
};

export const getAiSuggestions = async (selectedComponentId = null) => {
  const res = await client.get('/ai/suggestions', {
    params: selectedComponentId ? { selectedComponentId } : {}
  });
  return res.data.data;
};

export async function reviewRequest(path, method = 'get', data, params) {
  const result = await client.request({ url: '/reviews' + path, method, data, params });
  return result.data.data;
}

export async function accountRequest(path, method = 'get', data, params) {
  const response = await client.request({ url: '/account' + path, method, data, params });
  return response.data.data;
}

client.interceptors.response.use(response => response, error => {
  if ([401, 403].includes(error.response?.status) && !error.config?.url?.startsWith('/account/')) {
    window.dispatchEvent(new Event('workspace-access-changed'));
  }
  return Promise.reject(error);
});

export async function copilotGraphRequest(path, data) {
  const response = await client.post('/ai/graph/' + path, data);
  return response.data.data;
}
