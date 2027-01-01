# Phase 6B.3.1.1 — Node Engine and Lockfile Metadata Alignment

**Phase:** 6B.3.1.1 (Metadata Alignment Patch on Phase 6B.3.1)  
**Date:** 2026-12-31  
**Verification Environment:** Node.js `v22.15.0`, npm `11.18.0`  
**Status:** Complete — awaiting source ZIP review and explicit approval (Phase 6B.3.2 **not** started)

---

## 1. Root Cause

After Phase 6B.3.1 upgraded `mongoose@9.14.2`, `mongodb-memory-server@12.1.0`, `vitest@4.1.12` (pulling `vite@8.4.6` / `rolldown@1.6.0` on `server`), and `jsdom@29.1.1` on both frontends:
1. `server/package.json` declared `>=20.19.0` (omitting Vitest 4's exclusion of odd majors `21`/`23` and Vite 8 / Rolldown constraints).
2. `server/package-lock.json` root entry (`packages[""].engines.node`) was stale at `>=20.0.0`.
3. `apps/storefront/package.json` and `apps/admin/package.json` (and their lockfiles) still declared `>=20.0.0`, which did not reflect `jsdom@29.1.1` or `vitest@4.1.12`.

---

## 2. Actual Locked Dependency Engine Inspection & Chosen Ranges

All `engines.node` entries across every package in all three lockfiles were inspected before editing.

### `server/`
- `mongoose@9.14.2`, `mongodb@7.10.1`, `bson@7.4.0`, `mongodb-connection-string-url@7.0.3`, `mongodb-memory-server@12.1.0`, `mongodb-memory-server-core@12.1.0`, `mquery@6.0.1`: `>=20.19.0`
- `sharp@0.35.6` / `@img/sharp-*`: `>=20.9.0` (and `^20.9.0` on `win32-ia32`)
- `vite@8.4.6`, `rolldown@1.6.0`, `@rolldown/binding-*` (native bindings): `^20.19.0 || >=22.12.0`
- `vitest@4.1.12`: `^20.0.0 || ^22.0.0 || >=24.0.0` *(excludes odd majors 21 and 23)*
- `@rolldown/binding-wasm32-wasi@1.6.0` *(optional WASM fallback binding in lockfile)*: `^20.19.0 || ^22.13.0 || >=23.5.0`

**Chosen stricter intersection:** `"^20.19.0 || ^22.13.0 || >=24.0.0"`  
- Why stricter than `^20.19.0 || ^22.12.0 || >=24.0.0`? Intersecting required dependencies yields `^20.19.0 || ^22.12.0 || >=24.0.0`, while including the locked optional WASM fallback binding `@rolldown/binding-wasm32-wasi@1.6.0` narrows the Node 22 floor from `22.12.0` to `22.13.0`. Using `^20.19.0 || ^22.13.0 || >=24.0.0` satisfies **every** package in `server/package-lock.json` (required and optional), matches both frontends, and stays fully compatible with Node `22.15.0` and Render Node `22.x` LTS.

### `apps/storefront/` & `apps/admin/`
- `jsdom@29.1.1`: `^20.19.0 || ^22.13.0 || >=24.0.0`
- `@asamuzakjp/*`, `@exodus/bytes@1.16.0`, `data-urls@7.0.0`, `html-encoding-sniffer@6.0.0`, `whatwg-url@16.0.1`: `^20.19.0 || ^22.12.0 || >=24.0.0`
- `@csstools/*`, `entities@9.0.0`: `>=20.19.0`
- `undici@7.30.5`: `>=20.18.1`
- `lru-cache@11.6.8`: `20 || >=22`
- `vite@6.4.6`: `^18.0.0 || ^20.0.0 || >=22.0.0`
- `vitest@4.1.12`: `^20.0.0 || ^22.0.0 || >=24.0.0`

**Exact intersection:** `"^20.19.0 || ^22.13.0 || >=24.0.0"`

---

## 3. Lockfile Synchronization Results

Synchronized via `npm install --package-lock-only --ignore-scripts` (no `--force`, no `npm audit fix`, no version upgrades/downgrades/additions/removals):

| Package | `package.json` `engines.node` | `package-lock.json` `packages[""].engines.node` | `dependencies` Match | `devDependencies` Match | Dependency Version Diffs |
|---|---|---|---|---|---:|
| `server` | `^20.19.0 || ^22.13.0 || >=24.0.0` | `^20.19.0 || ^22.13.0 || >=24.0.0` | `true` | `true` | **0** |
| `apps/storefront` | `^20.19.0 || ^22.13.0 || >=24.0.0` | `^20.19.0 || ^22.13.0 || >=24.0.0` | `true` | `true` | **0** |
| `apps/admin` | `^20.19.0 || ^22.13.0 || >=24.0.0` | `^20.19.0 || ^22.13.0 || >=24.0.0` | `true` | `true` | **0** |

---

## 4. Exact Files Changed and Created

### Created
- `docs/PHASE_6B_3_1_1_ENGINE_ALIGNMENT.md` — This report.

### Modified
- `server/package.json` — `engines.node`: `">=20.19.0"` → `"^20.19.0 || ^22.13.0 || >=24.0.0"`.
- `server/package-lock.json` — Root `packages[""].engines.node`: `">=20.0.0"` → `"^20.19.0 || ^22.13.0 || >=24.0.0"`.
- `apps/storefront/package.json` — `engines.node`: `">=20.0.0"` → `"^20.19.0 || ^22.13.0 || >=24.0.0"`.
- `apps/storefront/package-lock.json` — Root `packages[""].engines.node`: `">=20.0.0"` → `"^20.19.0 || ^22.13.0 || >=24.0.0"`.
- `apps/admin/package.json` — `engines.node`: `">=20.0.0"` → `"^20.19.0 || ^22.13.0 || >=24.0.0"`.
- `apps/admin/package-lock.json` — Root `packages[""].engines.node`: `">=20.0.0"` → `"^20.19.0 || ^22.13.0 || >=24.0.0"`.
- `docs/PHASE_6B_3_1_DEPENDENCY_REMEDIATION.md` — Updated Node engine metadata, lockfile alignment confirmation, and verification results only.

Zero application source files, tests, configs, or dependency versions were modified.

---

## 5. Verification Results (Node `v22.15.0`, npm `11.18.0`)

| Package | `npm ci` | `npm ls --depth=0` | `npm audit --omit=dev` | `npm audit` (full) | `npm test` | `npm run build` |
|---|---|---|---|---|---|---|
| `server` | `exit 0` (245 audited) | Clean (18 direct deps) | `0` vulns (`exit 0`) | `0` vulns (`exit 0`) | **20 / 20 files · 191 / 191 passed** (`143.58s`) | N/A |
| `apps/storefront` | `exit 0` (221 audited) | Clean (13 direct deps) | `0` vulns (`exit 0`) | `0` vulns (`exit 0`) | **19 / 19 files · 62 / 62 passed** (`26.98s`) | `exit 0` (`index-DO7rNxtD.js 416.18 kB`, `7.27s`) |
| `apps/admin` | `exit 0` (221 audited) | Clean (13 direct deps) | `0` vulns (`exit 0`) | `0` vulns (`exit 0`) | **10 / 10 files · 45 / 45 passed** (`24.04s`) | `exit 0` (`index-C1EuQP_M.js 503.28 kB`, `7.62s`) |

**Grand Total:** **49 / 49 test files · 298 / 298 tests passed · 0 failed · 2 / 2 production builds succeeded · 6 / 6 audits clean (`0` vulnerabilities, `exit 0`).**

*(Confirmed `npm ci` preserved exact versions across all 3 packages: `server` `mongoose@9.14.2`, `zod@4.6.7`, `mongodb-memory-server@12.1.0`, `vitest@4.1.12`; both frontends `react-router-dom@7.18.8`, `vitest@4.1.12`, `jsdom@29.1.1`.)*

---

## 6. Scope Confirmation

No application code or out-of-scope findings (`PAY-002`, `MEDIA-001`, `MEDIA-002`, `ORDER-001`, `RATE-001`, `SCHED-001`, `LOG-001`, `SEC-002`, `USER-001`, `DOC-001`) were modified. Phase 6B.3.2 has **not** been started.
