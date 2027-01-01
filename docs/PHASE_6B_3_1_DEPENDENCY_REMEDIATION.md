# Phase 6B.3.1 — Dependency Security Remediation Report

**Phase:** 6B.3.1 (`DEP-001`, `DEP-002` / dev-only `DEP-003`)  
**Date:** 2026-12-31  
**Runtime:** Node.js `v22.15.0`, npm `11.18.0` (no root `package.json`)  
**Status:** Complete — awaiting source ZIP review and approval (Phase 6B.3.2 **not** started)

---

## 1. Initial Fresh Audit Results (Pre-Upgrade)

Fresh `npm audit` and `npm audit --omit=dev` were executed independently across all three packages prior to any edits:

| Package | Scope | Critical | High | Moderate | Low | Total |
|---|---|---:|---:|---:|---:|---:|
| `server` | `--omit=dev` (runtime) | **2** | **1** | 0 | 0 | **3** |
| `server` | Full (incl. dev) | 7 | 1 | 3 | 0 | 11 |
| `apps/storefront` | `--omit=dev` (runtime) | 0 | **1** | **1** | 0 | **2** |
| `apps/storefront` | Full (incl. dev) | 3 | 3 | 4 | 0 | 10 |
| `apps/admin` | `--omit=dev` (runtime) | 0 | **1** | **1** | 0 | **2** |
| `apps/admin` | Full (incl. dev) | 3 | 3 | 4 | 0 | 10 |

*(Confirmed no root `package.json` exists in `d:\rup`.)*

---

## 2. Vulnerable Dependency Paths & Advisories

### Backend (`server/`)
- **`mongoose@8.24.15` (direct, prod) → `mongodb@6.22.0` (transitive, prod):**
  - `GHSA-qmhq-mh7j-xr7c` (critical): SRV validation can redirect database traffic outside expected domain (`>=3.3.3 <7.8.0`).
  - `GHSA-77w5-j825-v4qm` (high): Timeout can expose other users' database replies (`>=6.11.0 <6.22.0`).
  - `GHSA-c5cf-gf4q-92vj` (moderate): OIDC `ENVIRONMENT` confusion bypasses `ALLOWED_HOSTS` (`>=6.7.0 <7.9.0`).
- **`zod@3.25.76` (direct, prod):**
  - `GHSA-mrhx-c7xc-m3w5` (high): Memory exhaustion validating oversized constrained collections (`<4.6.6`).
- **`mongodb-memory-server@10.4.3` (direct, dev) → `mongodb-memory-server-core` → `mongodb`:**
  - Pulled vulnerable `mongodb` driver line (`6.3.3 - 10.4.3`).
- **`vitest@2.1.9` (direct, dev) → `@vitest/mocker`, `tinypool`, `vite`, `vite-node`, `esbuild`:**
  - `GHSA-5xrq-8626-4rwp` (critical): Vitest UI arbitrary file read/exec (`<3.2.6`).
  - `GHSA-82fw-gwwq-j7x9` (moderate): `@vitest/mocker` redirect mock path traversal (`>=2.1.0 <4.1.11`).
  - `GHSA-qxg6-89mg-rqv8` (moderate): `@vitest/mocker` code injection via manual mock registration (`>=2.1.0-beta.7 <4.1.12`).
  - `GHSA-5gmw-xhrv-c9v3` & `GHSA-85c8-ppgw-ccpr` (critical): `tinypool` prototype pollution to RCE (`<2.1.2`).
  - `GHSA-p4f5-76q4-ffq7` (critical): Vite network-exposed dev server RCE (`>=4.0.0 <6.4.6`), plus Windows/launch-editor/fs advisories (`GHSA-4w7w-66w2-5vf9`, `GHSA-v6wh-96g9-6wx3`, `GHSA-698v-4r3x-3vcv`, `GHSA-r825-w8mm-5pxw`, `GHSA-587h-7wmj-h5pm`, `GHSA-9jrq-w75r-8gcw`, `GHSA-rq7h-c2jc-7f22`, `GHSA-fx2h-pf6j-xcff`).
  - `GHSA-67mh-4wv8-2f99` (moderate): `esbuild <=0.24.2` dev-server request bypass.

### Storefront (`apps/storefront/`) & Admin (`apps/admin/`)
- **`react-router-dom@6.30.6` (direct, prod) → `react-router@6.30.6` (transitive, prod):**
  - `GHSA-wrjc-x8rr-h8h6` (moderate): Open redirect via backslash in `<Link>`/`useNavigate` (`>=6.0.0 <7.18.0`).
  - `GHSA-337j-9hxr-rhxg` (moderate): SSR `deserializeErrors()` constructor injection (`>=6.4.0 <7.18.0`; N/A for client-only SPA).
  - `GHSA-7m2v-44vx-v55w` (moderate): Open redirect via tab character in `redirect()` (`>=6.4.0 <7.18.3`).
  - `GHSA-x8j4-g9rr-8j87` (high): ReDoS in `matchPath`/`matchRoutes` trailing-slash handling (`>=6.0.0 <7.18.3`).
- **`vitest@2.1.9` (direct, dev) → `@vitest/mocker`, `tinypool`, `vite`, `vite-node`, `esbuild`:** Same advisories listed above.
- **`jsdom@25.0.1` (direct, dev) → `parse5@7.3.0` (transitive, dev):**
  - `GHSA-wp8c-jm64-5g84` (high): `parse5` DoS via incorrect low-surrogate pairing (`>=7.0.0 <8.1.1`).

---

## 3. Upgrade Decisions & Reasoning

- **No blind `npm audit fix --force` was used.** Each upgrade was chosen explicitly after checking `engines` and `peerDependencies`:
  - **`vitest@4.1.12` instead of `5.1.2`:** Smallest safe major upgrade clearing every Vitest/`@vitest/mocker`/`tinypool`/`vite`/`esbuild` advisory while retaining `node >= 20.0.0` and `vite@^6.0.0` peer compatibility.
  - **`mongoose@9.14.2`:** Required to move transitive `mongodb` off `6.x` to `7.10.1` (no patched `mongoose@8.x` resolves all three advisories).
  - **`zod@4.6.7`:** Required to clear `GHSA-mrhx-c7xc-m3w5` (`<4.6.6`).
  - **`mongodb-memory-server@12.1.0`:** Required to deduplicate dev-only `mongodb` to `7.10.1` (no patched `10.x`/`11.x` exists).
  - **`react-router-dom@7.18.8`:** Required to move `react-router` to `7.18.8` (`>=7.18.3`). Keeps full React `18.3.1` compatibility (no React 19 upgrade required).
  - **`jsdom@29.1.1`:** Required to pull patched `parse5@8.1.1` (`>=8.1.1`).
- **Intentionally left unchanged (no advisories):** `bcryptjs`, `dotenv`, `express`, `express-rate-limit`, `helmet`, `pino`, `react`, `react-dom`, `lucide-react`, `tailwindcss`, `@vitejs/plugin-react`, `@testing-library/jest-dom`.

---

## 4. Exact Package Version Changes

| Package | App | Type | Before | After | Key Transitive Versions |
|---|---|---|---|---|---|
| `mongoose` | `server` | prod (direct) | `8.24.15` | **`9.14.2`** | `mongodb@7.10.1` *(was `6.22.0`)* |
| `zod` | `server` | prod (direct) | `3.25.76` | **`4.6.7`** | — |
| `mongodb-memory-server` | `server` | dev (direct) | `10.4.3` | **`12.1.0`** | `mongodb-memory-server-core@12.1.0`, `mongodb@7.10.1` (deduped) |
| `vitest` | `server` | dev (direct) | `2.1.9` | **`4.1.12`** | `@vitest/mocker@4.1.12`, `vite@8.4.6` |
| `react-router-dom` | `apps/storefront` | prod (direct) | `6.30.6` | **`7.18.8`** | `react-router@7.18.8` *(was `6.30.6`)* |
| `vitest` | `apps/storefront` | dev (direct) | `2.1.9` | **`4.1.12`** | `@vitest/mocker@4.1.12`, `vite@6.4.6` (deduped), `esbuild@0.25.12` |
| `jsdom` | `apps/storefront` | dev (direct) | `25.0.1` | **`29.1.1`** | `parse5@8.1.1` *(was `7.3.0`)* |
| `react-router-dom` | `apps/admin` | prod (direct) | `6.30.6` | **`7.18.8`** | `react-router@7.18.8` *(was `6.30.6`)* |
| `vitest` | `apps/admin` | dev (direct) | `2.1.9` | **`4.1.12`** | `@vitest/mocker@4.1.12`, `vite@6.4.6` (deduped), `esbuild@0.25.12` |
| `jsdom` | `apps/admin` | dev (direct) | `25.0.1` | **`29.1.1`** | `parse5@8.1.1` *(was `7.3.0`)* |

---

## 5. Breaking Changes Considered & Minimal Compatibility Fixes

### Backend
1. **Mongoose 9 middleware `next()` removal (`server/src/modules/inventory/inventoryTransaction.model.js`):**
   - `pre('bulkWrite', function guardBulkWrite(next, ops) ...)` updated to `pre('bulkWrite', function guardBulkWrite(ops) ...)` throwing synchronously instead of invoking `next(err)`. All append-only ledger guards (document `save`/`deleteOne`, query updates/deletes, `bulkWrite`) remain intact and verified.
2. **Zod 4 `custom` issue code & error option (`env.js`, `report.validation.js`, `inventory.validation.js`, `media.validation.js`):**
   - Replaced `z.ZodIssueCode.custom` → `'custom'`.
   - Replaced `{ invalid_type_error: '...' }` and `{ errorMap: () => ({ message: '...' }) }` → `{ error: '...' }`.
3. **Zod 4 `.default({}).optional()` behavior (`server/src/modules/products/product.validation.js`):**
   - **Caught by regression test (`products.test.js:390`):** In Zod 4, calling `.optional()` on a schema that already has `.default({})` applied `{}` when `optionValues` was omitted in `PATCH /api/v1/admin/variants/:variantId`, causing `updateVariant` to enter option validation with `{}` (`400`) instead of skipping it.
   - **Fix:** Removed `.default({})` from the shared `optionValuesSchema` base and applied `.default({})` only on `initialVariantSchema`, keeping `updateVariantSchema` as `optionValuesSchema.optional()`.
4. **Vitest 4 `poolOptions` removal (`server/vitest.config.js`):**
   - Removed deprecated `poolOptions.forks.singleFork` and replaced with top-level `maxWorkers: 1` alongside existing `fileParallelism: false`.
5. **Node.js `engines` (`server/package.json`, `apps/storefront/package.json`, `apps/admin/package.json`):**
   - Updated in Phase 6B.3.1.1 (see [PHASE_6B_3_1_1_ENGINE_ALIGNMENT.md](file:///d:/rup/docs/PHASE_6B_3_1_1_ENGINE_ALIGNMENT.md)) to **`^20.19.0 || ^22.13.0 || >=24.0.0`** across all three `package.json` files and synchronized into all three `package-lock.json` root entries (`packages[""].engines.node`) with **0** dependency version diffs.
   - This stricter intersection satisfies `mongoose@9.14.2`/`mongodb@7.10.1`/`mongodb-memory-server@12.1.0` (`>=20.19.0`), `vite@8.4.6`/`rolldown@1.6.0` (`^20.19.0 || >=22.12.0`), optional `@rolldown/binding-wasm32-wasi@1.6.0` (`^20.19.0 || ^22.13.0 || >=23.5.0`), `jsdom@29.1.1` (`^20.19.0 || ^22.13.0 || >=24.0.0`), and `vitest@4.1.12` (`^20.0.0 || ^22.0.0 || >=24.0.0`, excluding Node `21` and `23`).
6. **Non-breaking deprecation notice (not churned in this milestone):** Mongoose 9 logs a stderr deprecation warning recommending `returnDocument: 'after'` instead of `{ new: true }` on `findOneAndUpdate()` / `findOneAndReplace()`. Left untouched to keep scope minimal; safe to migrate during routine cleanup.

### Frontend (`apps/storefront` & `apps/admin`)
- Zero application source changes required for React Router 7.18.8 — all routes, guards, `createBrowserRouter`, `createMemoryRouter`, nested routes, checkout, guest lookup, and Vercel SPA rewrites work cleanly (and v6 future-flag warnings are gone).
- Three test-file timing/spy adjustments required solely for React Router v7 `startTransition` scheduling and Vitest 4 spy reuse:
  - `apps/admin/src/test/adminRoutesAndLayout.test.jsx` — awaited `findByRole` heading after `router.state.location.pathname === '/'`.
  - `apps/admin/src/test/overviewDashboard.test.jsx` — awaited `resolveSummary` assignment before invoking and awaited both `₹3,680.00` elements to commit.
  - `apps/storefront/src/test/cartContext.test.jsx` — called `failMergeSpy.mockClear()` before re-spying `cartService.mergeServerCart` because Vitest 4 reuses spy instances across repeat `vi.spyOn()` calls.
  - *(No assertions deleted or weakened.)*

---

## 6. Test & Build Results (Executed Live Post-Upgrade)

| Package | Command | Exit | Result |
|---|---|---:|---|
| `server` | `npm test` | `0` | **20 / 20** test files · **191 / 191** tests passed · `136.84s` |
| `apps/storefront` | `npm test` | `0` | **19 / 19** test files · **62 / 62** tests passed · `24.91s` |
| `apps/storefront` | `npm run build` | `0` | Vite `v6.4.6` · `1655` modules · `7.37s` (`dist/index.html 0.98 kB`, `index-ROszd0V8.css 28.05 kB`, `index-DO7rNxtD.js 416.18 kB`, gzip `121.60 kB`) |
| `apps/admin` | `npm test` | `0` | **10 / 10** test files · **45 / 45** tests passed · `12.01s` |
| `apps/admin` | `npm run build` | `0` | Vite `v6.4.6` · `1650` modules · `8.33s` (`dist/index.html 0.88 kB`, `index-CtwhnfCr.css 23.87 kB`, `index-C1EuQP_M.js 503.28 kB`, gzip `135.12 kB`)* |

*\*Harmless Vite >500 kB chunk info notice on Admin bundle after React Router 7 upgrade; consider route-level code-splitting later.*  
**Grand Total:** **49 / 49 test files · 298 / 298 tests passed · 0 failed · 2 / 2 production builds succeeded.**

---

## 7. Final Fresh Audit Results (Post-Upgrade)

| Package | Scope | Exit | Critical | High | Moderate | Low | Info | Total |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| `server` | `npm audit --omit=dev` | `0` | 0 | 0 | 0 | 0 | 0 | **0** |
| `server` | `npm audit` (full) | `0` | 0 | 0 | 0 | 0 | 0 | **0** |
| `apps/storefront` | `npm audit --omit=dev` | `0` | 0 | 0 | 0 | 0 | 0 | **0** |
| `apps/storefront` | `npm audit` (full) | `0` | 0 | 0 | 0 | 0 | 0 | **0** |
| `apps/admin` | `npm audit --omit=dev` | `0` | 0 | 0 | 0 | 0 | 0 | **0** |
| `apps/admin` | `npm audit` (full) | `0` | 0 | 0 | 0 | 0 | 0 | **0** |

No advisories were suppressed or ignored.

---

## 8. Remaining Vulnerabilities & Accepted Risks

- **Remaining npm audit vulnerabilities:** **None (0 across all 6 audits).**
- **Non-security observations / follow-ups (out of Phase 6B.3.1 scope):**
  - Mongoose 9 `{ new: true }` deprecation warning (functional today; migrate to `returnDocument: 'after'` in routine maintenance).
  - Admin Vite bundle just crossed `500 kB` minified (`503.28 kB`, gzip `135.12 kB`); route-level code-splitting optional later.
  - Note: `productDetailAndDiscovery.test.jsx` failed once under heavy parallel CPU load on the first run and passed cleanly both standalone and in the full rerun (`62/62`).
  - Untouched Phase 6B findings: `PAY-002`, `MEDIA-001`, `MEDIA-002`, `ORDER-001`, `RATE-001` (incl. `ERR_ERL_CREATED_IN_REQUEST_HANDLER`), `SCHED-001`, `LOG-001`, `SEC-002`, `USER-001`, `DOC-001`.

---

## 9. Deployment / Runtime Compatibility Requirements

- **Backend (Render):** Requires Node.js matching **`^20.19.0 || ^22.13.0 || >=24.0.0`** (Node `22.x` LTS ≥ `22.13.0` recommended; verified on `v22.15.0` / npm `11.18.0`; `server/package.json` and `server/package-lock.json` root metadata match exactly). Run `npm ci` in production to install locked `mongoose@9.14.2`, `mongodb@7.10.1`, and `zod@4.6.7`. Verify against Atlas MongoDB server version (MongoDB 7.x/8.x fully supported by driver `7.10.1`).
- **Frontends (Vercel):** Declare **`^20.19.0 || ^22.13.0 || >=24.0.0`** in both `package.json` and `package-lock.json` root metadata (verified matching with `0` version diffs; accounts for `jsdom@29.1.1` and `vitest@4.1.12` test tooling alongside builds).
- **Phase 6B.3.1.1 post-alignment verification (`npm ci` → `npm ls --depth=0` → audits → tests/builds):** `server` `20/20` files (`191/191` tests, `143.58s`), `apps/storefront` `19/19` files (`62/62` tests, `26.98s`, build `7.27s`), `apps/admin` `10/10` files (`45/45` tests, `24.04s`, build `7.62s`), and all 6 `npm audit` checks exit `0` with `0` vulnerabilities.
- **No database schema changes or data migrations required** (`mongoose@9.14.2` verified against existing schemas, unique/partial/sparse/collation/TTL indexes, replica-set transactions, and `ensureDatabaseIndexes()`).
