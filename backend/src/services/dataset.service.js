const { loadYamlDirectory } = require('../parser/yamlParser');
const { validateDataset } = require('../validators/datasetValidator');
const { normalizeDataset } = require('../graph/normalization');
const { DependencyGraph } = require('../graph/graph');
const { toComponentId } = require('../models/Component');
const ecosystemStore = require('./ecosystemStore');
const { getDatabase } = require('../database/sqlite');
const config = require('../config');

function validateMutation(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw Object.assign(new Error('Expected a component object.'), { status: 400 });
  }
  if (data.name !== undefined && !toComponentId(data.name)) {
    throw Object.assign(new Error('Enter a name containing a letter or number.'), { status: 400 });
  }
  if (data.type !== undefined && !['SERVICE', 'APPLICATION', 'DATABASE', 'EXTERNAL'].includes(data.type)) {
    throw Object.assign(new Error('Unknown component type.'), { status: 400 });
  }
  for (const field of ['dependencies', 'consumers']) {
    if (data[field] !== undefined && (!Array.isArray(data[field]) || data[field].some(name => !toComponentId(name)))) {
      throw Object.assign(new Error(field + ' must contain component names.'), { status: 400 });
    }
  }
}

class DatasetService {
  constructor() {
    this.graph = null;
    this.validationReport = null;
    this.normalizedData = null;
    this.rawParsed = null;
    this.seedValidRecords = null; // Pre-validated seed records (source of truth)
    this.initialized = false;
  }

  initialize(dirPath = config.datasetDir) {
    this.rawParsed = loadYamlDirectory(dirPath);
    // Run validation once on seed data, save validRecords as seed source of truth
    const seedReport = validateDataset(this.rawParsed);
    this.seedValidRecords = seedReport.validRecords;
    this.validationReport = seedReport;
    this._rebuildGraph();
    this.initialized = true;
    return this.getSummary();
  }

  /**
   * Rebuilds the in-memory graph by:
   *  1. Starting from seed YAML validRecords
   *  2. Applying ecosystem store mutations (deletions, updates, new components)
   *  3. Re-normalizing and rebuilding graph
   *
   * Does NOT re-parse YAML — uses pre-validated seed records.
   */
  _rebuildGraph() {
    const storeState = ecosystemStore.getState();

    // A reviewed topology can replace the seed while retaining the usual CRUD overlay.
    const active = getDatabase().prepare('SELECT graph FROM active_topology WHERE id = 1').get();
    const snapshot = active ? JSON.parse(active.graph) : null;
    let records = snapshot ? this._snapshotRecords(snapshot).filter(record => record.filename !== 'user-created') :
      this.seedValidRecords.map(record => ({ ...record }));

    const deletedNames = records.filter(record => storeState.deletedIds.includes(record._id || toComponentId(record.serviceName)))
      .map(record => toComponentId(record.serviceName));

    // 2. Apply deletions — remove seed components marked as deleted
    records = records.filter(rec => {
      const id = rec._id || toComponentId(rec.serviceName);
      return !storeState.deletedIds.includes(id);
    });

    // Inferred components have no YAML record. Materialize their persisted edits.
    const declared = new Set(records.map(record => record._id || toComponentId(record.serviceName)));
    for (const id of Object.keys(storeState.updates)) {
      if (!declared.has(id) && !storeState.deletedIds.includes(id)) {
        const names = records.flatMap(record => [...record.dependencies, ...record.consumers]);
        records.push({ serviceName: names.find(name => toComponentId(name) === id) || id,
          dependencies: [], consumers: [], filename: null });
      }
    }

    // 3. Apply updates to seed components
    records = records.map(rec => {
      const id = rec._id || toComponentId(rec.serviceName);
      const patch = storeState.updates[id];
      if (!patch) return rec;
      return {
        ...rec,
        type: patch.type || rec.type,
        dependencies: patch.dependencies !== undefined ? patch.dependencies : rec.dependencies,
        consumers: patch.consumers !== undefined ? patch.consumers : rec.consumers
      };
    });

    // 4. Add user-created components as synthetic validated records
    for (const uc of storeState.components) {
      records.push({
        serviceName: uc.name,
        type: uc.type || 'SERVICE',
        dependencies: uc.dependencies || [],
        consumers: uc.consumers || [],
        filename: 'user-created',
        filePath: null,
        ownership: snapshot?.nodes.find(node => node.id === uc._id)?.metadata?.ownership,
        _isUserCreated: true,
        _id: uc._id
      });
    }

    // 5. Normalize and build graph from the merged records
    const hidden = new Set([...storeState.deletedIds, ...deletedNames]);
    for (const component of storeState.components) hidden.delete(component._id);
    for (const record of records) {
      record.dependencies = record.dependencies.filter(name => !hidden.has(toComponentId(name)));
      record.consumers = record.consumers.filter(name => !hidden.has(toComponentId(name)));
    }
    this.normalizedData = normalizeDataset(records);
    if (snapshot) {
      const provenance = new Map(snapshot.edges.map(edge => [JSON.stringify([edge.source, edge.target]), edge]));
      for (const edge of this.normalizedData.edges) {
        const original = provenance.get(JSON.stringify([edge.source, edge.target]));
        if (original) {
          edge.declaredIn = original.declaredIn || edge.declaredIn;
          edge.origins = original.origins || edge.origins;
          if (original.requirement) edge.requirement = original.requirement;
          if (original.fallbackGroup) edge.fallbackGroup = original.fallbackGroup;
          if (original.relationshipKind) edge.relationshipKind = original.relationshipKind;
          if (original.observed) {
            edge.observed = original.observed;
            edge.observedOnly = original.observedOnly;
          }
        }
      }
    }
    this.graph = DependencyGraph.fromNormalizedData(this.normalizedData);
  }

  _snapshotRecords(snapshot) {
    const records = new Map(snapshot.nodes.map(node => [node.id, {
      _id: node.id,
      serviceName: node.name,
      type: node.type,
      ownership: node.metadata?.ownership,
      observedService: node.metadata?.observedService,
      kubernetes: node.metadata?.kubernetes,
      filename: node.sourceFile,
      dependencies: [],
      consumers: []
    }]));
    for (const edge of snapshot.edges) {
      records.get(edge.target).dependencies.push(records.get(edge.source).serviceName);
    }
    return [...records.values()];
  }

  replaceTopology(snapshot) {
    const db = getDatabase();
    db.transaction(() => {
      ecosystemStore.reset();
      for (const record of this._snapshotRecords(snapshot)) {
        if (record.filename === 'user-created') {
          ecosystemStore.addComponent({ ...record, name: record.serviceName });
        }
      }
      db.prepare('INSERT OR REPLACE INTO active_topology (id, graph) VALUES (1, ?)').run(JSON.stringify(snapshot));
      this._rebuildGraph();
    })();
  }

  /**
   * Public method: rebuild graph after a mutation has been persisted to the store.
   */
  rebuild() {
    this.ensureInitialized();
    this._rebuildGraph();
    return this.getSummary();
  }

  ensureInitialized() {
    if (!this.initialized || !this.graph) {
      this.initialize();
    }
  }

  getGraph() {
    this.ensureInitialized();
    return this.graph;
  }

  getValidationReport() {
    this.ensureInitialized();
    return this.validationReport;
  }

  getSummary() {
    this.ensureInitialized();
    return {
      componentCount: this.graph.getAllComponents().length,
      edgeCount: this.graph.edges.length,
      validationIssues: this.validationReport.issues.length,
      isValid: this.validationReport.isValid
    };
  }

  // ─── CRUD Methods ───────────────────────────────────────────────────────────

  /**
   * Create a new user-defined component.
   * @param {object} data — { name, type, dependencies[], consumers[] }
   * @returns {object} The created component's toJSON representation
   */
  createComponent(data) {
    validateMutation(data);
    this.ensureInitialized();
    const { name, type, dependencies = [], consumers = [] } = data;
    const id = toComponentId(name);

    if (!id) throw Object.assign(new Error("A component name needs a letter or number."), { status: 400 });
    if (this.graph.hasComponent(id) || this.graph.getAllComponents().some(c => toComponentId(c.name) === id)) {
      const err = new Error(`A component with the name "${name}" already exists (ID: ${id}).`);
      err.status = 409;
      throw err;
    }

    const record = {
      _id: id,
      name: name.trim(),
      type: type || 'SERVICE',
      dependencies,
      consumers
    };

    ecosystemStore.addComponent(record);
    this._rebuildGraph();

    const comp = this.graph.getComponent(id);
    return comp ? comp.toJSON() : null;
  }

  /**
   * Update an existing component (seed or user-created).
   * @param {string} id
   * @param {object} data — { name?, type?, dependencies?, consumers? }
   * @returns {object} The updated component's toJSON representation
   */
  updateComponent(id, data) {
    validateMutation(data);
    this.ensureInitialized();

    if (!this.graph.hasComponent(id)) {
      const err = new Error(`Component not found: ${id}`);
      err.status = 404;
      throw err;
    }

    const storeState = ecosystemStore.getState();
    const userComp = storeState.components.find(c => c._id === id);

    const component = this.graph.getComponent(id);
    const newName = userComp && data.name !== undefined ? data.name.trim() : component.name;
    const occupied = this.graph.getComponent(toComponentId(newName));
    if ((occupied && occupied.id !== id) || this.graph.getAllComponents().some(other =>
      other.id !== id && toComponentId(other.name) === toComponentId(newName))) {
      throw Object.assign(new Error('Component name already exists.'), { status: 409 });
    }
    getDatabase().transaction(() => {
      this._reconcileReferences(component, data, newName);
      ecosystemStore.updateComponent(id, { ...data, name: newName });
    })();

    this._rebuildGraph();
    const comp = this.graph.getComponent(id);
    return comp ? comp.toJSON() : null;
  }

  // A canonical edge can be declared at either endpoint. Update both declarations
  // in one transaction so removing or renaming an endpoint survives a rebuild.
  _reconcileReferences(component, data, newName) {
    for (const neighbor of this.graph.getAllComponents()) {
      const patch = {};
      for (const [field, inverse, metadata] of [
        ['dependencies', 'consumers', 'declaredConsumers'],
        ['consumers', 'dependencies', 'declaredDependencies']
      ]) {
        const original = neighbor.metadata[metadata] || [];
        const includesNeighbor = data[field] === undefined || data[field].some(name =>
          [neighbor.id, toComponentId(neighbor.name)].includes(toComponentId(name)));
        const revised = original.flatMap(name => {
          if (![component.id, toComponentId(component.name)].includes(toComponentId(name))) return [name];
          return includesNeighbor ? [newName] : [];
        });
        if (revised.length !== original.length || revised.some((name, i) => name !== original[i])) {
          patch[inverse] = revised;
        }
      }
      if (Object.keys(patch).length) ecosystemStore.updateComponent(neighbor.id, patch);
    }
  }

  /**
   * Delete a component from the ecosystem.
   * @param {string} id
   */
  deleteComponent(id) {
    this.ensureInitialized();

    if (!this.graph.hasComponent(id)) {
      const err = new Error(`Component not found: ${id}`);
      err.status = 404;
      throw err;
    }

    getDatabase().transaction(() => {
      this._reconcileReferences(this.graph.getComponent(id), { dependencies: [], consumers: [] });
      ecosystemStore.deleteComponent(id);
    })();
    this._rebuildGraph();
    return { deleted: true, id };
  }

  /**
   * Reset ecosystem to seed YAML state.
   */
  resetEcosystem() {
    this.ensureInitialized();
    const db = getDatabase();
    db.transaction(() => {
      ecosystemStore.reset();
      db.prepare('DELETE FROM active_topology').run();
      this._rebuildGraph();
    })();
    return this.getSummary();
  }

  /**
   * Returns whether a component is user-created (vs. seed data).
   */
  isUserCreated(id) {
    const state = ecosystemStore.getState();
    return state.components.some(c => c._id === id);
  }
}

const datasetServiceInstance = new DatasetService();

module.exports = datasetServiceInstance;
