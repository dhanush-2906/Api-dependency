import React, { useRef } from 'react';
import { 
  Search, 
  Server, 
  AppWindow, 
  Database, 
  Globe, 
  X,
  Compass,
  Plus
} from 'lucide-react';

const FILTER_TYPES = [
  { id: 'ALL', label: 'All' },
  { id: 'SERVICE', label: 'Services' },
  { id: 'APPLICATION', label: 'Apps' },
  { id: 'DATABASE', label: 'Databases' },
  { id: 'EXTERNAL', label: 'External' }
];

export default function SearchFilterBar({
  components,
  searchQuery,
  onSearchChange,
  selectedType,
  onTypeSelect,
  selectedComponentId,
  onSelectComponent,
  onAddComponent
}) {
  const searchInputRef = useRef(null);

  const filtered = components.filter((c) => {
    const matchesQuery = c.name.toLowerCase().includes(searchQuery.toLowerCase());
    const matchesType = selectedType === 'ALL' || c.type === selectedType;
    return matchesQuery && matchesType;
  });

  const getIcon = (type) => {
    switch (type) {
      case 'SERVICE': return <Server size={12} color="var(--service-color)" />;
      case 'APPLICATION': return <AppWindow size={12} color="var(--app-color)" />;
      case 'DATABASE': return <Database size={12} color="var(--db-color)" />;
      case 'EXTERNAL': return <Globe size={12} color="var(--external-color)" />;
      default: return <Server size={12} />;
    }
  };

  const getTypeCounts = (typeId) => {
    if (typeId === 'ALL') return components.length;
    return components.filter(c => c.type === typeId).length;
  };

  return (
    <aside className="discovery-sidebar">
      <div className="discovery-header">
        <div className="discovery-heading">
          <h2 className="panel-heading">Components <span>{filtered.length}</span></h2>
          {onAddComponent && (
            <button className="btn-icon discovery-add" aria-label="Add Component" title="Add Component" onClick={onAddComponent}>
              <Plus size={17} aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="search-container">
          <Search size={14} className="search-icon-pos" />
          <input
            ref={searchInputRef}
            type="text"
            className="search-input-field"
            aria-label="Find components" placeholder="Find a component…"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            onKeyDown={event => {
              if (event.key === 'Escape' && searchQuery) onSearchChange('');
            }}
          />
          {searchQuery ? (
            <button 
              className="btn-icon search-clear"
              onClick={() => { onSearchChange(''); searchInputRef.current?.focus(); }}
              aria-label="Clear search"
              title="Clear search"
            >
              <X size={12} />
            </button>
          ) : null}
        </div>

        <div className="filter-pills-row">
          {FILTER_TYPES.map((type) => (
            <button
              key={type.id}
              className={`filter-pill ${selectedType === type.id ? 'active' : ''}`}
              aria-pressed={selectedType === type.id}
              onClick={() => onTypeSelect(type.id)}
            >
              {type.label} ({getTypeCounts(type.id)})
            </button>
          ))}
        </div>

      </div>

      <div className="component-navigator-list">
        {filtered.length === 0 ? (
          <div style={{ padding: '30px 16px', textAlign: 'center', color: 'var(--text-muted)' }}>
            <Compass size={24} style={{ opacity: 0.4, marginBottom: 6 }} />
            <p style={{ fontSize: '0.78rem' }}>No components match your search filter.</p>
          </div>
        ) : (
          filtered.map((comp) => {
            const isSelected = comp.id === selectedComponentId;
            return (
              <button
                aria-pressed={isSelected}
                key={comp.id}
                className={`nav-item ${isSelected ? 'selected' : ''}`}
                onClick={() => onSelectComponent(comp.id)}
              >
                <div className="nav-item-left">
                  <span className={'component-type-icon ' + comp.type.toLowerCase()} aria-hidden="true">{getIcon(comp.type)}</span>
                  <span className="nav-item-name">{comp.name}</span>
                  {comp.isUserCreated && (
                    <span className="user-created-dot" title="User-created component" />
                  )}
                </div>
                <span className={`nav-item-type-badge ${comp.type.toLowerCase()}`}>
                  {comp.type === 'SERVICE' ? 'API' : comp.type.substring(0, 3)}
                </span>
              </button>
            );
          })
        )}
      </div>
    </aside>
  );
}
