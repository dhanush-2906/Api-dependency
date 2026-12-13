import React, { useState, useEffect, useCallback, useRef } from 'react';
import { ReactFlowProvider } from '@xyflow/react';

import TeamInbox from './components/Accounts/TeamInbox';
import SavedViews from './components/Accounts/SavedViews';
import AccountPanel from './components/Accounts/AccountPanel';
import ChangeReview from './components/Reviews/ChangeReview';
import Header from './components/Header/Header';
import MetricCards from './components/Metrics/MetricCards';
import SearchFilterBar from './components/Search/SearchFilterBar';
import DependencyGraph from './components/DependencyGraph/DependencyGraph';
import ComponentDetailsPanel from './components/ComponentDetails/ComponentDetailsPanel';
import ImpactResultsPanel from './components/ImpactPanel/ImpactResultsPanel';
import ValidationModal from './components/Validation/ValidationModal';
import CommandPaletteModal from './components/CommandPalette/CommandPaletteModal';
import ComponentModal from './components/Ecosystem/ComponentModal';
import DeleteConfirmModal from './components/Ecosystem/DeleteConfirmModal';
import MutationToast from './components/Ecosystem/MutationToast';
import AiCopilotDrawer from './components/Copilot/AiCopilotDrawer';
import { ListTree, Network, SlidersHorizontal } from 'lucide-react';

import {
  accountRequest,
  getGraphData,
  getComponents,
  getComponentById,
  getMetrics,
  getValidationReport,
  simulateFailure,
  analyzeChangeImpact,
  createComponent,
  updateComponent,
  deleteComponent,
  resetEcosystem
} from './services/api';

export default function App({ account, onAccountChange, onSignOut }) {
  const [inbox, setInbox] = useState(null);
  const [inboxOpen, setInboxOpen] = useState(false);
  const [savedViewsOpen, setSavedViewsOpen] = useState(false);
  const [mapSettings, setMapSettings] = useState(() => ({
    scope: window.innerWidth <= 600 ? 'focus' : 'all', depth: 1, source: '', target: ''
  }));
  const [accountOpen, setAccountOpen] = useState(false);
  const canEdit = account.role !== 'viewer';
  const [review, setReview] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    const base = params.get('base');
    const proposed = params.get('proposed');
    return base && proposed ? { base, proposed } : null;
  });
  const [mobilePanel, setMobilePanel] = useState('map');
  const [mapExpanded, setMapExpanded] = useState(false);
  const selectionRequest = useRef(0);
  const [components, setComponents] = useState([]);
  const [graphData, setGraphData] = useState(null);
  const [metrics, setMetrics] = useState(null);
  const [validationReport, setValidationReport] = useState(null);

  const [selectedComponentId, setSelectedComponentId] = useState(null);
  const [selectedDetails, setSelectedDetails] = useState(null);
  const [loadingDetails, setLoadingDetails] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedType, setSelectedType] = useState('ALL');

  const [mode, setMode] = useState('NORMAL'); // 'NORMAL' | 'FAILURE_SIMULATION' | 'CHANGE_IMPACT_ANALYSIS'
  const [impactData, setImpactData] = useState(null);

  const [layoutDirection, setLayoutDirection] = useState('LR');
  const [isValidationOpen, setIsValidationOpen] = useState(false);
  const [isPaletteOpen, setIsPaletteOpen] = useState(false);
  const [isCopilotOpen, setIsCopilotOpen] = useState(false);

  const [loading, setLoading] = useState(true);
  const [loadingImpact, setLoadingImpact] = useState(false);
  const [loadingMessage, setLoadingMessage] = useState('Initializing Dependency Topology...');
  const [error, setError] = useState(null);

  // ─── Ecosystem CRUD State ──────────────────────────────────────────────────
  const [ecosystemModal, setEcosystemModal] = useState({ open: false, mode: 'add', initialData: null });
  const [deleteModal, setDeleteModal] = useState({ open: false, details: null });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [toast, setToast] = useState(null);

  useEffect(() => {
    if (!account.id) return;
    let active = true;
    const refresh = () => accountRequest('/notifications').then(data => {
      if (active) setInbox(data);
    }).catch(() => {});
    refresh();
    window.addEventListener('focus', refresh);
    const timer = setInterval(refresh, 30000);
    return () => { active = false; clearInterval(timer); window.removeEventListener('focus', refresh); };
  }, [account.id, inboxOpen]);

  const showToast = (type, message) => setToast({ type, message });
  const dismissToast = () => setToast(null);

  // Handle component selection
  const handleSelectComponent = useCallback(async (id) => {
    if (!id) return;
    const request = ++selectionRequest.current;
    setLoadingDetails(true);
    setSelectedDetails(null);
    setSelectedComponentId(id);
    try {
      const details = await getComponentById(id);
      if (request === selectionRequest.current) setSelectedDetails(details);
    } catch (err) {
      if (request === selectionRequest.current) setToast({ type: 'error', message: 'Could not load component details. Select it again to retry.' });
    } finally {
      if (request === selectionRequest.current) setLoadingDetails(false);
    }
  }, []);

  // ─── Initial Data Fetch ────────────────────────────────────────────────────
  const loadInitialData = async () => {
    try {
      setLoading(true);
      setError(null);
      const [gData, cList, mData, vReport] = await Promise.all([
        getGraphData(),
        getComponents(),
        getMetrics(),
        getValidationReport()
      ]);

      setGraphData(gData);
      setComponents(cList);
      setMetrics(mData);
      setValidationReport(vReport);

      // Default selection to first service if available
      if (cList && cList.length > 0) {
        const firstService = cList.find(c => c.type === 'SERVICE') || cList[0];
        handleSelectComponent(firstService.id);
      }
    } catch (err) {
      console.error('Failed to load initial dataset:', err);
      setError('The workspace could not load its data. Check your connection and retry.');
    } finally {
      setLoading(false);
    }
  };

  /**
   * Refresh all ecosystem data after a CRUD or AI mutation (no page reload).
   * Optionally selects a specific component ID after refresh.
   */
  const refreshEcosystem = useCallback(async (selectId = null) => {
    try {
      const [gData, cList, mData] = await Promise.all([
        getGraphData(),
        getComponents(),
        getMetrics()
      ]);
      setGraphData(gData);
      setComponents(cList);
      setMetrics(mData);
      setImpactData(null);
      setMode('NORMAL');

      const nextId = selectId || selectedComponentId;
      if (cList.some(c => c.id === nextId)) {
        await handleSelectComponent(nextId);
      } else {
        selectionRequest.current++;
        setSelectedDetails(null);
        setSelectedComponentId(null);
      }
    } catch (err) {
      setError('Your change was saved, but the workspace could not refresh. Retry to load the latest graph.');
    }
  }, [selectedComponentId, handleSelectComponent]);

  useEffect(() => {
    loadInitialData();
  }, []);

  // Global Keyboard Shortcuts (Ctrl+K / Cmd+K for Palette, Ctrl+J / Cmd+J for AI Copilot)
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (document.querySelector("dialog[open]")) return;
      if (e.key === 'Escape') {
        setMapExpanded(false);
      } else if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        setIsPaletteOpen(prev => !prev);
      } else if ((e.metaKey || e.ctrlKey) && e.key === 'j') {
        e.preventDefault();
        setIsCopilotOpen(prev => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const inspect = (id) => {
    handleSelectComponent(id);
    setMobilePanel('inspect');
  };

  // Simulate Failure
  const handleSimulateFailure = async (id) => {
    try {
      setLoadingImpact(true);
      setLoadingMessage('Simulating outage & tracing downstream blast radius...');
      const impact = await simulateFailure(id);
      setImpactData(impact);
      setMode('FAILURE_SIMULATION');
      inspect(Array.isArray(id) ? id[0] : id);
    } catch (err) {
      showToast('error', 'Outage simulation failed. Please retry.');
    } finally {
      setLoadingImpact(false);
    }
  };

  // Analyze Change Impact
  const handleAnalyzeChange = async (id) => {
    try {
      setLoadingImpact(true);
      setLoadingMessage('Calculating downstream change propagation & validation scope...');
      const impact = await analyzeChangeImpact(id);
      setImpactData(impact);
      setMode('CHANGE_IMPACT_ANALYSIS');
      inspect(id);
    } catch (err) {
      showToast('error', 'Change analysis failed. Please retry.');
    } finally {
      setLoadingImpact(false);
    }
  };

  // Run Preset Scenario
  const handleRunScenario = (id, scenarioType) => {
    if (scenarioType === 'FAILURE') {
      handleSimulateFailure(id);
    } else {
      handleAnalyzeChange(id);
    }
  };

  // Reset Simulation Mode
  const handleResetSimulation = () => {
    setMode('NORMAL');
    setImpactData(null);
  };

  const handleToggleLayout = () => {
    setLayoutDirection(prev => (prev === 'LR' ? 'TB' : 'LR'));
  };

  // ─── Ecosystem CRUD Handlers ───────────────────────────────────────────────

  const handleOpenAddModal = () => {
    setEcosystemModal({ open: true, mode: 'add', initialData: null });
  };

  const handleOpenEditModal = (details) => {
    setEcosystemModal({ open: true, mode: 'edit', initialData: details });
  };

  const handleCloseEcosystemModal = () => {
    setEcosystemModal(prev => ({ ...prev, open: false }));
  };

  const handleCreateComponent = async (formData) => {
    setIsSubmitting(true);
    try {
      const result = await createComponent(formData);
      handleCloseEcosystemModal();
      showToast('success', `"${result.component.name}" added to ecosystem.`);
      await refreshEcosystem(result.component.id);
    } catch (err) {
      const msg = err.response?.data?.error || err.response?.data?.errors?.[0] || 'Failed to create component.';
      showToast('error', msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleUpdateComponent = async (formData) => {
    if (!ecosystemModal.initialData?.component) return;
    const id = ecosystemModal.initialData.component.id;
    setIsSubmitting(true);
    try {
      const result = await updateComponent(id, formData, ecosystemModal.initialData.revision);
      handleCloseEcosystemModal();
      showToast('success', `"${result.component.name}" updated successfully.`);
      await refreshEcosystem(result.component.id);
    } catch (err) {
      const msg = err.response?.data?.error || err.response?.data?.errors?.[0] || 'Failed to update component.';
      showToast('error', msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleOpenDeleteModal = (details) => {
    setDeleteModal({ open: true, details });
  };

  const handleCloseDeleteModal = () => {
    setDeleteModal({ open: false, details: null });
  };

  const handleConfirmDelete = async () => {
    if (!deleteModal.details) return;
    const { component } = deleteModal.details;
    setIsDeleting(true);
    try {
      await deleteComponent(component.id, deleteModal.details.revision);
      handleCloseDeleteModal();
      showToast('success', `"${component.name}" removed from ecosystem.`);
      setSelectedDetails(null);
      setSelectedComponentId(null);
      await refreshEcosystem(null);
    } catch (err) {
      const msg = err.response?.data?.error || 'Failed to delete component.';
      showToast('error', msg);
    } finally {
      setIsDeleting(false);
    }
  };

  const handleResetEcosystem = async () => {
    if (!window.confirm('Restore the seed dataset? This removes saved changes and custom components.')) return;
    try {
      await resetEcosystem();
      showToast('success', 'Ecosystem reset to seed dataset.');
      setSelectedDetails(null);
      setSelectedComponentId(null);
      await refreshEcosystem(null);
    } catch (err) {
      showToast('error', 'Failed to reset ecosystem.');
    }
  };

  if (loading) {
    return (
      <div className="app-shell" style={{ alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ textAlign: 'center' }}>
          <div style={{ fontSize: '1.1rem', fontWeight: 600, color: 'var(--brand-primary)', marginBottom: '6px' }}>
            {loadingMessage}
          </div>
          <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
            Parsing YAML datasets &amp; building canonical graph model.
          </p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="app-shell" style={{ alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ maxWidth: '440px', padding: '24px', background: 'var(--bg-surface)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-lg)', textAlign: 'center' }}>
          <div style={{ fontSize: '1rem', fontWeight: 700, color: '#ef4444', marginBottom: '8px' }}>
            Unable to Connect to Backend
          </div>
          <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginBottom: '16px' }}>{error}</p>
          <button className="btn btn-primary" onClick={loadInitialData}>
            Retry Connection
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={mapExpanded ? 'app-shell atlas-map-focus' : 'app-shell'}>
      <Header
        onOpenReview={() => setReview({ base: "", proposed: "live" })}
        components={components}
        mode={mode}
        onReset={handleResetSimulation}
        onOpenValidation={() => setIsValidationOpen(true)}
        onOpenPalette={() => setIsPaletteOpen(true)}
        onRunScenario={handleRunScenario}
        validationReport={validationReport}
        onResetEcosystem={account.role === "admin" ? handleResetEcosystem : undefined}
        onOpenSavedViews={account.id ? () => setSavedViewsOpen(true) : undefined}
        onOpenInbox={account.id ? () => setInboxOpen(true) : undefined}
        unreadNotifications={inbox?.unread || 0}
        onOpenAccount={account.id ? () => setAccountOpen(true) : undefined}
        account={account}
        onOpenCopilot={() => setIsCopilotOpen(prev => !prev)}
        isCopilotOpen={isCopilotOpen}
      />

      <MetricCards
        metrics={metrics}
        onSelectComponent={inspect}
      />

      <nav className="panel-switch" aria-label="Workspace panels">{[[ListTree, 'list', 'Components'], [Network, 'map', 'Map'], [SlidersHorizontal, 'inspect', 'Inspector']].map(([Icon, id, name]) =>
        <button key={id} aria-pressed={mobilePanel === id} onClick={() => setMobilePanel(id)}><Icon size={16}/>{name}</button>)}</nav>
      <main className={'main-workspace panel-' + mobilePanel + (mapExpanded ? ' map-expanded' : '')}>
        <SearchFilterBar
          components={components}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          selectedType={selectedType}
          onTypeSelect={setSelectedType}
          selectedComponentId={selectedComponentId}
          onSelectComponent={inspect}
          onAddComponent={canEdit ? handleOpenAddModal : undefined}
        />

        <ReactFlowProvider>
          <DependencyGraph
            graphData={graphData}
            settings={mapSettings}
            onSettingsChange={setMapSettings}
            panel={mobilePanel}
            expanded={mapExpanded}
            onToggleExpanded={() => setMapExpanded(previous => !previous)}
            selectedComponentId={selectedComponentId}
            selectedDetails={selectedDetails}
            onSelectComponent={inspect}
            mode={mode}
            impactData={impactData}
            loadingImpact={loadingImpact}
            layoutDirection={layoutDirection}
            onToggleLayout={handleToggleLayout}
            onReset={handleResetSimulation}
          />
        </ReactFlowProvider>

        <aside className="inspector-sidebar">
          {mode !== 'NORMAL' && impactData && (
            <ImpactResultsPanel
              impactData={impactData}
              onReset={handleResetSimulation}
              onSelectComponent={inspect}
            />
          )}
          <ComponentDetailsPanel
            selectedDetails={selectedDetails}
            components={components}
            onSimulateFailure={handleSimulateFailure}
            onAnalyzeChange={handleAnalyzeChange}
            onSelectComponent={inspect}
            onEditComponent={canEdit ? handleOpenEditModal : undefined}
            onDeleteComponent={canEdit ? handleOpenDeleteModal : undefined}
            loadingImpact={loadingImpact}
            loadingDetails={Boolean(selectedComponentId) && loadingDetails}
          />

        </aside>
      </main>

      {savedViewsOpen && <SavedViews onClose={() => setSavedViewsOpen(false)}
        settings={{ ...mapSettings, selectedId: selectedComponentId || '', search: searchQuery.slice(0, 120), type: selectedType, layout: layoutDirection }}
        onLoad={view => {
          const exists = id => components.some(component => component.id === id);
          setSearchQuery(view.search);
          setSelectedType(view.type);
          setLayoutDirection(view.layout);
          setMapSettings({ scope: view.scope, depth: view.depth, source: exists(view.source) ? view.source : '', target: exists(view.target) ? view.target : '' });
          setMode('NORMAL');
          setImpactData(null);
          if (view.selectedId && exists(view.selectedId)) handleSelectComponent(view.selectedId);
          else {
            selectionRequest.current++;
            setSelectedComponentId(null);
            setSelectedDetails(null);
          }
          setMobilePanel('map');
          setSavedViewsOpen(false);
        }} />}
      {inboxOpen && <TeamInbox inbox={inbox} onUpdate={setInbox} onClose={() => setInboxOpen(false)}
        onReview={selection => { setInboxOpen(false); setReview(selection); }}
        owners={[...new Set(components.map(component => component.metadata?.ownership?.owner).filter(Boolean))].sort()} />}
      {accountOpen && <AccountPanel account={account} onClose={() => setAccountOpen(false)} onAccountChange={onAccountChange} onSignOut={onSignOut} />}
      {review && <ChangeReview canEdit={canEdit} canRequestReview={Boolean(account.id) && canEdit}
        initial={review} onClose={() => setReview(null)} onApply={refreshEcosystem} />}

      <ValidationModal
        isOpen={isValidationOpen}
        onClose={() => setIsValidationOpen(false)}
        validationReport={validationReport}
      />

      <CommandPaletteModal
        isOpen={isPaletteOpen}
        onClose={() => setIsPaletteOpen(false)}
        components={components}
        selectedComponentId={selectedComponentId}
        onSelectComponent={inspect}
        onSimulateFailure={handleSimulateFailure}
        onAnalyzeChange={handleAnalyzeChange}
        onResetSimulation={handleResetSimulation}
        onToggleLayout={handleToggleLayout}
        onOpenValidation={() => setIsValidationOpen(true)}
        metrics={metrics}
      />

      {/* ─── Ecosystem Management Modals ─────────────────────────────── */}
      <ComponentModal
        mode={ecosystemModal.mode}
        isOpen={ecosystemModal.open}
        onClose={handleCloseEcosystemModal}
        onSubmit={ecosystemModal.mode === 'add' ? handleCreateComponent : handleUpdateComponent}
        allComponents={components}
        initialData={ecosystemModal.initialData}
        isSubmitting={isSubmitting}
      />

      <DeleteConfirmModal
        isOpen={deleteModal.open}
        onClose={handleCloseDeleteModal}
        onConfirm={handleConfirmDelete}
        componentName={deleteModal.details?.component?.name || ''}
        isDeleting={isDeleting}
        downstreamCount={deleteModal.details?.totalDownstreamCount || 0}
      />

      {/* ─── AI Architecture Copilot Drawer & Launcher ───────────────── */}
      <AiCopilotDrawer
        isOpen={isCopilotOpen}
        onClose={() => setIsCopilotOpen(false)}
        selectedComponentId={selectedComponentId}
        selectedDetails={selectedDetails}
        mode={mode}
        impactData={impactData}
        onSelectComponent={inspect}
        onRefreshEcosystem={refreshEcosystem}
        onGraphDraft={canEdit ? draft => {
          setIsCopilotOpen(false);
          setReview({ base: draft.baseId, proposed: draft.id });
        } : undefined}
      />

      <MutationToast toast={toast} onDismiss={dismissToast} />
    </div>
  );
}
