# Frontend Mock & Contracts Snapshot

Mirror of the Siyaq/my-siyak-canvas frontend mock data and contract layer,
captured as a read-only reference snapshot.

## Source

| Field | Value |
| --- | --- |
| Project | `/Users/tariq/code/syaaq/my-siyak-canvas` |
| Branch | `feat/ai-generation-pipeline` |
| Commit | `e03e7264c092da477a371c2c12f4199d7ef35034` |
| Snapshot date | 2026-08-08 |
| Files mirrored | 61 |
| Total size | ~888 KB |

Three tracked files were dirty at snapshot time and were captured as-is
(uncommitted edits are part of the snapshot):

- `src/services/contracts/types.ts`
- `src/services/mocks/api/identity.ts`
- `src/services/mocks/store.ts`

## Layout

```
.
├── MANIFEST.txt              # sha256 + size + mtime + path for every file
├── orval.config.ts           # Orval client generator config (root-level)
├── docs/
│   ├── api-contracts.md      # Hand-written contract notes (12 KB)
│   ├── openapi.yaml          # Backend OpenAPI 3 spec (canonical)
│   └── generated-client.sha256  # SHA256 of every Orval-generated client file
├── public/
│   └── openapi.yaml          # Byte-identical copy served as static asset
└── src/
    └── services/
        ├── contracts/        # Frontend TypeScript contract types + auth + errors
        │   ├── types.ts
        │   ├── auth.ts
        │   └── errors.ts
        └── mocks/            # In-memory mock API used when demo flag is on
            ├── api.ts
            ├── index.ts (mocks root)
            ├── store.ts            # In-memory mutable store
            ├── seed.ts             # Seed data entrypoint
            ├── dev-mailbox.ts
            ├── latency.ts
            ├── in-memory-token-store.ts
            ├── local-storage-token-store.ts
            ├── api/                # Per-domain mock implementations
            │   ├── account.ts
            │   ├── admin.ts
            │   ├── auth.ts
            │   ├── billing.ts
            │   ├── credits.ts
            │   ├── helpers.ts
            │   ├── identity.ts
            │   ├── index.ts
            │   ├── notification.ts
            │   ├── presentation.ts
            │   ├── ticket.ts
            │   └── version.ts
            ├── fixtures/           # Static seed data per domain
            │   ├── audit.ts
            │   ├── direction-templates.ts
            │   ├── helpers.ts
            │   ├── identities.ts
            │   ├── index.ts
            │   ├── invoices.ts
            │   ├── ledger.ts
            │   ├── notifications.ts
            │   ├── payments.ts
            │   ├── presentation-types.ts
            │   ├── presentations.ts
            │   ├── pricing.ts
            │   ├── referrals.ts
            │   ├── settings.ts
            │   ├── subscriptions.ts
            │   ├── tickets.ts
            │   ├── topups.ts
            │   ├── users.ts
            │   └── versions.ts
            └── *.test.ts           # Vitest specs for mock behavior
```

## Notable observations from the source

- `docs/openapi.yaml` and `public/openapi.yaml` are byte-identical
  (sha256 `1e77ac9f…37a8`). Both are included.
- The `docs/generated-client.sha256` index lists 283 generated client files
  with their content hashes; useful as an integrity check after regenerating.
- The mock layer is the *runtime* backend when `isDemoEnabled()` is true
  (default), but it is also the source of in-memory stores used by Vitest
  regardless of demo flag. See `src/services/index.ts` for the runtime
  wiring.

## Verification

Every file in this snapshot is byte-identical to the source. To re-verify:

```sh
cd /Users/tariq/code/syaaq/my-siyak-canvas
shasum -a 256 -c /Users/tariq/code/frontend-mock-snapshot-2026-08-08/MANIFEST.txt
```

(The MANIFEST stores hashes in `<sha>  <size>  <mtime>  <path>` format;
extract the first two columns per line to feed a verifier of your choice.)

## Scope

In scope: mocks + fixtures + frontend contracts + OpenAPI specs +
Orval generator config + generated-client integrity index.

Out of scope (intentionally not copied): HTTP adapters under
`src/services/http/`, the live backend under `backend/`, the resolver
`src/services/index.ts`, the `isDemoEnabled` flag, dependencies, lockfiles,
build output, and tests outside `src/services/mocks/`.
