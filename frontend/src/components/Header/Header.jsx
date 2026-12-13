import React from 'react';
import { Activity, Bell, ChevronDown, Command, Database, GitCompareArrows, ListChecks, Network, RotateCcw, Sparkles, UserCircle } from 'lucide-react';

export default function Header({ onOpenInbox, unreadNotifications, onOpenSavedViews, onOpenAccount, account, onOpenReview, onOpenValidation, onOpenPalette, onResetEcosystem, onOpenCopilot, isCopilotOpen, validationReport, onRunScenario, components }) {
  const scenarios = [
    ['auth-service', 'FAILURE', 'Auth outage'],
    ['inventory-service', 'CHANGE', 'Inventory change'],
    ['product-catalog-service', 'FAILURE', 'Catalog outage'],
    ['payment-gateway', 'FAILURE', 'Gateway outage']
  ].filter(([id]) => components.some(component => component.id === id));

  return (
    <header className="app-header">
      <div className="workspace-brand"><span className="workspace-mark"><Network size={21} aria-hidden="true" /></span>Dependency Intelligence</div>
      <nav className="workspace-tools" aria-label="Workspace tools">
        <button onClick={onOpenReview}><GitCompareArrows size={16} /> Change review</button>
        <button className="workspace-commands" aria-label="Commands" onClick={onOpenPalette} title="Open commands (Ctrl or Cmd + K)"><Command size={16} /> <span>Commands</span> <kbd aria-hidden="true">K</kbd></button>
        <details className="workspace-menu" onKeyDown={event => {
          if (event.key === 'Escape') { event.currentTarget.open = false; event.currentTarget.querySelector('summary').focus(); }
        }} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false; }}>
          <summary><Database size={15} /> Workspace <ChevronDown size={13} className="workspace-chevron" aria-hidden="true" /></summary>
          <div onClick={event => { event.currentTarget.closest('details').open = false; }}>
            {onOpenSavedViews && <button onClick={onOpenSavedViews}><ListChecks size={15} />Saved views</button>}
            <button onClick={onOpenValidation}><ListChecks size={15} />Dataset checks ({validationReport?.issues.length ?? 0} issues)</button>
            {scenarios.map(([id, type, label]) => <button key={id} onClick={() => onRunScenario(id, type)}><Activity size={15}/>{label}</button>)}
            {onResetEcosystem && <button onClick={onResetEcosystem}><RotateCcw size={15} />Restore seed dataset</button>}
          </div>
        </details>
        <button className="copilot-action" aria-expanded={isCopilotOpen} onClick={onOpenCopilot}><Sparkles size={15} /> Copilot</button>
        {onOpenInbox && <button className="workspace-inbox" onClick={onOpenInbox} aria-label={'Team notifications' + (unreadNotifications ? ', ' + unreadNotifications + ' unread' : '')}><Bell size={16} />{unreadNotifications > 0 && <span>{unreadNotifications}</span>}</button>}
        {onOpenAccount && <button onClick={onOpenAccount}><UserCircle size={16} />{account.username}</button>}
      </nav>
    </header>
  );
}
