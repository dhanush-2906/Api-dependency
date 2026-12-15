# API Dependency Visualizer & Change Impact Analyzer

A graph workspace for exploring service dependencies and estimating which components a planned change or outage could affect. Built for UPS Hackathon 2026, use case 2026 GH-CTI-01.

## Run locally

Use Node.js 24. From the repository root, install the two packages separately.

```sh
npm ci --prefix backend
npm ci --prefix frontend
npm run backend:dev
```

Start `npm run frontend:dev` in another terminal and open http://localhost:5173. Vite forwards API requests to Express on port 5000. To serve the compiled app and API together, run `npm run frontend:build` and `npm start`.

## Explore the graph

Select a component to inspect its providers and consumers. Change the map scope to **Selected neighborhood** to isolate its direct connections. **Simulate outage** and **Analyze change impact** highlight downstream components and show one shortest explanation per affected component. **Exit analysis** returns to exploration. On narrow screens the Components, Map, and Inspector buttons switch panels.

On desktop, **Expand map** uses the full workspace for the graph. **Restore panels** or Escape brings back the overview, component list, and inspector.

The Workspace menu includes dataset checks, available seed scenarios and seed restoration. Commands opens with Ctrl/Cmd + K. Copilot opens with Ctrl/Cmd + J. Recognized questions use the local graph engine. For model-assisted questions set `HF_TOKEN` in `backend/.env` for local development, or in the platform environment for deployment. The backend sends prompt context to Hugging Face when it uses that service.

## Graph and storage

Express loads YAML from `backend/data` or `DATASET_DIR`. Dependencies and consumers both normalize to provider → consumer edges. Breadth-first traversal separates direct consumers from transitive ones. Reachability describes potential exposure according to the declared topology. The graph includes inferred components referenced by other records.

SQLite stores component additions, seed overrides and deletions. Edits rebuild the in-memory graph. Seed restoration clears the edits and rebuilds from YAML. An empty database can import an existing legacy mutations JSON file alongside it. Set `SQLITE_DB_PATH` to control the database location.

The API exposes `/api/components`, `/api/graph`, `/api/metrics`, `/api/validation`, `/api/impact/failure/:id`, `/api/impact/change/:id`, and the Copilot chat, execute and suggestions routes under `/api/ai`.

## Deploy on one server

Use one application instance per SQLite database. Docker Compose runs the Node 24 application and a Caddy reverse proxy. Only Caddy publishes ports. The application runs as a non-root user with a read-only filesystem and a persistent workspace volume at `/var/data`.

### Docker Compose with automatic HTTPS

1. Point a DNS name such as `atlas.example.com` at a Linux server with Docker Engine and the Docker Compose v2 plugin. Allow inbound TCP ports 80 and 443. Keep both free for Caddy. If you publish an IPv6 record, it must also reach this server.
2. From the repository root on the server, prepare the configuration once. Use the generated value for `WORKSPACE_PASSWORD` and your DNS name for `WORKSPACE_DOMAIN` in `.env`. Leave the optional integrations empty until needed.

   ```sh
   umask 077
   cp -n .env.example .env
   openssl rand -hex 32
   ```

3. Build and start both services. Caddy obtains and renews the certificate. Replace the sample hostname in the health check.

   ```sh
   docker compose config --quiet
   docker compose up --build --wait
   docker compose ps
   curl --fail --show-error https://atlas.example.com/api/health
   ```

4. Open the HTTPS address and use the setup key to create an administrator with a different password. Clear `WORKSPACE_PASSWORD` in `.env`, run `docker compose up --wait`, and sign in again. The server requires a setup key of at least 12 characters on an empty workspace.

The public health check returns `UP` when Express can read the SQLite accounts table. Inspect startup or certificate failures with `docker compose logs --tail=100 app proxy`. Use `docker compose down` to stop. Keep the same project directory name for upgrades so Compose reuses the workspace and certificate volumes. The `down -v` option deletes them.

Before upgrading, create a verified backup, copy it to a restricted location off the server, then update the source and rerun `docker compose up --build --wait`. The following commands place a copy in the current directory.

```sh
backup="atlas-$(date -u +%Y%m%dT%H%M%SZ).db"
docker compose exec -T app node backend/scripts/backup-workspace.js create "/var/data/$backup"
docker compose cp "app:/var/data/$backup" "./$backup"
chmod 600 "./$backup"
```

The SQLite volume starts with the bundled YAML dataset. To bring an existing workspace across, create a verified backup on the source server and copy it into an empty volume **before first start**. Run the following from the new project directory with the backup named `workspace-backup.db`. The copy fails if a destination database already exists.

```sh
docker compose build app
docker compose run --rm --no-deps -T app node -e "require('node:fs').writeFileSync(process.env.SQLITE_DB_PATH, require('node:fs').readFileSync(0), { flag: 'wx', mode: 0o600 })" < workspace-backup.db
docker compose run --rm --no-deps app node backend/scripts/backup-workspace.js verify /var/data/ecosystem.db
```

Set optional integration values in the server's `.env` and rerun `docker compose up --wait`. For scheduled imports, set `TOPOLOGY_SYNC_DIR=/imports` and put readable exports under `sync/kubernetes/` and `sync/telemetry/`. For GitHub alerts, configure the repository and signing secret together and use `https://atlas.example.com/api/integrations/github` with your own hostname in GitHub. A signed GitHub ping receives HTTP 204.

### Render or an existing HTTPS proxy

The Render blueprint builds the frontend, serves the API and UI on one origin and uses a paid Starter instance with a 1 GB persistent disk at `/var/data`. Provisioning this blueprint incurs hosting charges. Select the branch containing the deployment changes when configuring the service.

For a native Node 24 installation, set `NODE_ENV=production`, `PORT`, `WORKSPACE_PASSWORD`, `WORKSPACE_ORIGIN` and an absolute `SQLITE_DB_PATH` on durable storage in your service manager. Run `npm run build` from the root, then run `node backend/src/server.js` under an unprivileged account with write access to the database directory. Route the whole HTTPS origin to this process. Set `TRUST_PROXY_HOPS=1` only when a single trusted reverse proxy overwrites forwarding headers and clients cannot reach Node directly. This gives each client its own sign-in rate limit.

With `NODE_ENV=production`, use HTTPS and set a strong `WORKSPACE_PASSWORD` as the setup key. Render generates this secret. Open the workspace and use it to create the first administrator with an individual password. Existing deployments retain their graph data. Once the administrator exists, the workspace uses individual sessions and the shared operator credentials expire. The setup key can then be removed from the deployment. Set `WORKSPACE_ORIGIN` to the exact public HTTPS origin if the ingress rewrites the Host header. The health probe at `/api/health` is public.

### Accounts and roles

| Role | Workspace access |
| --- | --- |
| Viewer | Explore the graph and snapshots, run impact simulations and Copilot questions, compare contracts, preview imports, and read reports |
| Editor | Viewer access plus component edits, snapshots, drafts, reviews, imports, applying topology changes, and executing Copilot edits |
| Administrator | Editor access plus member management, audit history, and seed dataset restoration |

An administrator creates setup links under **Workspace account → Members**. Share each one-time link with its intended recipient. It expires after 24 hours and lets the recipient choose their own password. An administrator can disable an account, change its role, or issue a replacement setup link. Disabling an account and resetting its credentials revoke existing sessions. The application keeps at least one enabled administrator with an active password.

Use **Workspace → Saved views** to save a personal component selection, filter, layout, or path. Saved views are available across sessions for the same account.

The audit history records the account, action, affected subject, and time. Component forms reject changes when the workspace revision has moved since the component was loaded.

For local development, a new workspace without a setup key runs in local mode. Set `WORKSPACE_PASSWORD` and restart the backend to exercise individual accounts on a test database.

### Backup and recovery

Run the online backup command with the same `SQLITE_DB_PATH` as the server. Use a new destination and store the result in a restricted location.

```sh
node backend/scripts/backup-workspace.js create /path/to/workspace-backup.db
node backend/scripts/backup-workspace.js verify /path/to/workspace-backup.db
```

The backup includes graph data, versions, accounts, and audit history. Session credentials and pending setup codes are cleared from the copy. Verify restoration by starting a separate instance with a copy and checking graph revisions and sign-in before replacing a production database. To recover an enabled administrator through trusted server access, pipe a new password to `node backend/scripts/recover-admin.js USERNAME` using the server's database path. The script revokes existing sessions.

## Verification

```sh
npm test
npm run frontend:build
node backend/scripts/verify-sqlite-persistence.js
```

Jest and the restart verification script use temporary SQLite databases. Coverage includes parsing, graph direction, cyclic traversal, impact analysis, Copilot operations, workspace access, and persistence across rebuilds.

## Trace a dependency path

Choose **Trace path** in the map scope, then select a provider and a consumer. The map isolates a shortest directed path. Expand the path to see the available declaration source for each hop. In **Selected neighborhood**, set the hop depth to expand the view.

## Review architecture changes

Open **Change review** in the header. Name and save the live topology as a snapshot, or choose a snapshot and start a what-if draft from it. Draft edits persist independently. Compare any two versions to see component and relationship changes, newly introduced cycles, and shortest paths to applications whose upstream exposure changed.

Large comparisons open in a paginated change table. Choose **View map** to switch to the graph.

Import one or more YAML files or a folder of manifests. The preview shows graph size and references inferred from other records. Each YAML document accepts a component record or an array of records. Backstage Component, API, and Resource YAML entities can also be imported. Optional `owner`, `repository`, `runbook`, and `tests` fields attach ownership and verification context. You can edit this information in a draft as well.

**Markdown report** downloads the comparison. Save both versions as snapshots to copy a stable review link for people with workspace access and record comments or review decisions. Applying a proposal saves a recovery snapshot first. If the live graph differs from the baseline, compare against live before applying. To restore a previous version, compare live with that snapshot and apply it.

### GitHub pull request reviews

The **Topology review** GitHub Actions check compares the PR merge base with the proposed commit. Its job summary and Markdown artifact combine topology changes under `backend/data` with findings for configured OpenAPI contracts. The report includes review owners and test suites from component metadata when available. OpenAPI findings include suggested checks and distinguish declared direct consumers from callers observed on the exact HTTP method and route.

To include OpenAPI changes, add `.github/dependency-review.json` with provider component IDs and repository-relative spec paths. Use the optional `traces` list for sanitized OTLP JSON samples checked into the repository. The workflow reads trace evidence from the merge base.

```json
{
  "contracts": {
    "order-api": "specs/orders.yaml"
  },
  "traces": ["evidence/order-api-otlp.json"]
}
```

The default is advisory for breaking findings. Set the repository Actions variable `DEPENDENCY_REVIEW_FAIL_ON_BREAKING` to `true` to fail the check on confirmed breaking findings. Configure the workflow job as a required check in GitHub to enforce it on merges. Invalid inputs fail the workflow separately. Review the report’s coverage notes for unsupported OpenAPI constructs.

To compare Git revisions locally, run:

```sh
node backend/scripts/review-pr.js main HEAD
node backend/scripts/review-pr.js main HEAD --fail-on-breaking
```

Exit code 1 indicates breaking findings in opt-in mode. Exit code 2 indicates invalid inputs or a comparison error. To compare only topology files from two directories, run:

```sh
node backend/scripts/review-topology.js path/to/baseline path/to/proposed
```

### OpenAPI contract checks

Open **Change review → OpenAPI** and upload baseline and proposed OpenAPI 3.0 or 3.1 specifications in YAML or JSON. The checker detects removed operations and response fields, newly required request inputs, incompatible types and enums, and removed media types or success responses. It also flags security changes and deprecations for review. The results include a Markdown report and suggested verification steps.

Local references are resolved within each file. External references and advanced schema constraints can require manual review. Choose a topology and API provider to match changed operations against imported trace routes. Topology consumers are listed as review candidates separately from callers observed on a specific operation.

Run the same checks in CI with:

```sh
node backend/scripts/review-contract.js baseline.yaml proposed.yaml --fail-on-breaking
```

The command writes Markdown to standard output. With `--fail-on-breaking`, it exits with code 1 when it detects a breaking finding. Invalid inputs exit with code 2.

### Telemetry import and incident investigation

Open **Change review → Telemetry** and select a baseline topology and one or more OTLP JSON trace exports containing `resourceSpans`. Each side of a cross-service call needs a matching trace and parent span, plus a `service.name` resource attribute. A `service.namespace`, when present, qualifies the service identity. The importer pairs client/server spans and explicitly linked producer/consumer spans. It shows unmatched spans and deduplicates repeated trace/span IDs.

The preview separates observed-only links, corroborated manifest links, and manifest links without a match in the sample. Save a trace snapshot to compare the overlay before applying it. Only aggregated relationship evidence is saved, including call counts, error counts, sample times, and HTTP route templates when available. Evidence imported for a relationship describes that sample. A later import replaces evidence for matched relationships and retains older evidence for other links.

Select an edge to inspect its provenance and observed HTTP operations. Dashed edges on the live map represent observed-only relationships. In **Change review → Incidents**, select one or more affected components and a topology version to rank common upstream providers and see the paths and trace signals behind the ranking.

### Scheduled topology updates

Set `TOPOLOGY_SYNC_DIR` to an operator-managed directory on the server. Publish rendered YAML exports under its `kubernetes/` subdirectory and sanitized OTLP JSON exports under `telemetry/`. Each folder is a current export batch. Write exports to a temporary location and rename the completed files into place. The worker reads regular files immediately inside each subdirectory and accepts up to 8 MiB per source batch.

The worker starts with the server. Set `TOPOLOGY_SYNC_INTERVAL_SECONDS` from 15 to 86,400 seconds. The default is 300 seconds. An unchanged export and baseline reuse their existing snapshots. A Kubernetes snapshot is compared with the preceding Kubernetes snapshot. A trace snapshot overlays the current live topology and saves that baseline for review. Scheduled imports leave the live revision intact.

Open **Change review → Sync** to see the last check, last successful import, newest observed call, and available comparisons. An invalid or absent export leaves the previous successful snapshot available. An unmatched declaration counts as a gap in the trace sample.

### Dependency criticality and fallback modeling

In a what-if draft, choose **Edit dependency policy** to mark a relationship as required, optional, or part of a fallback group. Providers in the same fallback group for one consumer can substitute for each other. A required provider outage makes the consumer unavailable. An optional provider outage degrades it. A fallback group makes the consumer unavailable when all its providers fail. Existing relationships default to required.

Use **Simulate simultaneous outages** in the component inspector to test multiple failures against the same model. The results show unavailable components, degraded components, and available or exhausted fallback groups. Criticality counts unavailable downstream components. Blast radius counts unavailable and degraded components. Change analysis still shows reachable downstream components for review and testing.

### Kubernetes topology

Choose **Kubernetes manifests** under **Change review → Import YAML**. Upload rendered manifests or a folder containing them. The importer maps Services to workloads using selectors in the same namespace, connects Ingress resources to their backend Services, and records explicit workload references to ConfigMaps, Secrets, and persistent storage. To declare a service-to-service dependency, add a `dependency-intelligence.io/depends-on` annotation with comma-separated Service names or `namespace/service` references. Use `dependency-intelligence.io/owner` to set a team explicitly.

Preview and save the result as a snapshot for comparison. The import records secret references by name and excludes secret contents, environment variable values, and raw manifests. Links derived from declarations describe the manifests. Import OTLP traces for runtime call evidence.

### Team notifications

Signed-in users can follow owning teams from the bell menu. Applying a topology change creates an in-app notification for subscribers of affected teams, with links to the before and applied snapshots. Ownership names are matched case-insensitively.

Before applying a proposed change, editors and administrators can open a topology comparison and select **Request team review**. Subscribers to affected teams receive an in-app request linked to the exact comparison snapshots. Sending the same revision again shows its existing request. Later draft edits can be reviewed separately. The inbox identifies review requests and applied changes independently.

#### GitHub pull request notifications

Set `GITHUB_REVIEW_REPOSITORY` to the repository in `owner/name` form and `GITHUB_REVIEW_WEBHOOK_SECRET` to a strong shared secret. Configure a GitHub repository webhook to send the **Pull requests** event as `application/json` to your HTTPS workspace URL at `/api/integrations/github`. Use the same secret in the webhook settings. For private repositories, configure `GITHUB_REVIEW_TOKEN` with repository access and **Pull requests** and **Contents** read permissions.

Opening, reopening, updating, or marking a pull request ready for review queues an inbox check. The worker reads the changed files from GitHub and uses the base revision's OpenAPI mappings and the live workspace's component ownership to find affected teams. It follows declared downstream relationships and groups matching team subscriptions into one notification per user and PR revision. An inbox item links to its GitHub pull request. Drafts stay quiet until ready for review, and deliveries for superseded revisions are skipped.

### Build a graph from a description

The builder accepts up to 128 KiB of description text. Drafts use a 4 MiB topology size budget instead of a component count. Descriptions longer than 5,000 characters use local extraction, which works best with explicit statements and repeated component names. Larger maps use a grid overview and can be narrowed to a component's direct neighborhood. Automatic whole-graph rankings and report paths have processing budgets. The dashboard and reports indicate when detailed analysis is reduced. A selected component's outage still reports exact affected counts.

Open **Copilot → Build graph**. Describe the named services, applications, databases, and how they interact. For example, “Storefront is an application. Storefront calls Catalog API. Catalog API uses Primary DB or Replica DB.”

Choose a sample under **Load an example** to fill the description with a 100-node or 150-node commerce system. The picker shows the expected number of dependencies for each sample.

Preview the proposed graph and review any questions. **Save and review draft** opens a comparison against the live workspace. You can edit the draft before applying it. A configured Hugging Face model can interpret free-form descriptions. Local extraction handles explicit sentences if the model is unavailable. The original paragraph is used for extraction. The persisted draft contains the resulting components and relationships.

To verify extraction with the checkout architecture fixture, run `node backend/scripts/verify-hf-graph.js` with `HF_TOKEN` configured. The command checks exact components, relationship direction, optional dependencies, failover grouping, and draft isolation. It fails if the model falls back to local extraction. Use `--local` to check the built-in parser without credentials. Model-assisted previews show supporting quotes for review.
