import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Info, RefreshCw, ShieldAlert } from 'lucide-react';
import { useAdminAuth } from '../context/AdminAuthContext.jsx';
import { isAdminRole } from '../features/auth/roles.js';
import { Button, Card, Dialog, Input } from '../components/ui/index.js';
import { formatCatalogError } from '../features/catalog/catalogUtils.js';
import { formatUtcDateTime } from '../features/orders/orderConstants.js';
import {
  SETTING_LIMITS,
  TAX_MODES,
  diffSettings,
  formatTaxRatePercent,
  validateSettingsDraft,
} from '../features/settings/settingsConstants.js';
import { fetchSettings, updateSettings } from '../features/settings/settingsService.js';

function toDraft(doc) {
  return {
    onlineReservationTtlMinutes: String(doc?.onlineReservationTtlMinutes ?? ''),
    pickupReservationTtlHours: String(doc?.pickupReservationTtlHours ?? ''),
    taxMode: doc?.taxMode || 'NONE',
    taxLabel: doc?.taxLabel || '',
    defaultTaxRateBps: String(doc?.defaultTaxRateBps ?? ''),
    maxActiveGuestPickupOrders: String(doc?.maxActiveGuestPickupOrders ?? ''),
    maxActiveCustomerPickupOrders: String(doc?.maxActiveCustomerPickupOrders ?? ''),
  };
}

export function SettingsPage() {
  const { user } = useAdminAuth();
  const isAdmin = isAdminRole(user?.role);

  const onlineTtlId = useId();
  const pickupTtlId = useId();
  const taxModeId = useId();
  const taxLabelId = useId();
  const taxRateId = useId();
  const guestCapId = useId();
  const customerCapId = useId();

  const [persisted, setPersisted] = useState(null);
  const [draft, setDraft] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [forbidden, setForbidden] = useState(false);

  const [fieldErrors, setFieldErrors] = useState({});
  const [feedback, setFeedback] = useState(null);

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pendingPayload, setPendingPayload] = useState(null);
  const [pendingDiff, setPendingDiff] = useState([]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');

  const abortRef = useRef(null);
  const seqRef = useRef(0);
  const saveLockRef = useRef(false);
  const persistedRef = useRef(null);

  const loadSettings = useCallback(async () => {
    if (!isAdmin) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;

    setLoading(true);
    setError('');
    setForbidden(false);

    try {
      const res = await fetchSettings({ signal: controller.signal });
      if (seq !== seqRef.current) return;
      const doc = res.data;
      persistedRef.current = doc;
      setPersisted(doc);
      setDraft(toDraft(doc));
      setFieldErrors({});
      setLoading(false);
    } catch (err) {
      if (err?.isAborted || seq !== seqRef.current) return;
      if (err?.status === 403) {
        persistedRef.current = null;
        setForbidden(true);
        setError('Store settings are restricted to Admin accounts.');
        setPersisted(null);
        setDraft(null);
      } else {
        setError(formatCatalogError(err, 'Could not load store settings.'));
        if (!persistedRef.current) {
          setPersisted(null);
          setDraft(null);
        }
      }
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    if (!isAdmin) return undefined;
    loadSettings();
    return () => {
      abortRef.current?.abort();
      seqRef.current += 1;
    };
  }, [isAdmin, loadSettings]);

  const handleReview = (e) => {
    e.preventDefault();
    if (!draft || !persisted) return;

    const { errors, payload } = validateSettingsDraft(draft);
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }

    const changes = diffSettings(persisted, payload);
    if (changes.length === 0) {
      setFieldErrors({});
      setFeedback({ type: 'info', text: 'No settings were changed.' });
      return;
    }

    // Send only changed fields to minimize concurrent overwrite surface
    const patchPayload = {};
    for (const c of changes) {
      patchPayload[c.key] = payload[c.key];
    }

    setFieldErrors({});
    setSaveError('');
    setPendingPayload(patchPayload);
    setPendingDiff(changes);
    setConfirmOpen(true);
  };

  const handleConfirmSave = async () => {
    if (saveLockRef.current || !pendingPayload) return;
    saveLockRef.current = true;
    setSaving(true);
    setSaveError('');

    try {
      const res = await updateSettings(pendingPayload);
      if (res?.data && typeof res.data === 'object') {
        persistedRef.current = res.data;
        setPersisted(res.data);
        setDraft(toDraft(res.data));
      }
      setConfirmOpen(false);
      setPendingPayload(null);
      setPendingDiff([]);
      setFeedback({
        type: 'success',
        text: 'Store settings updated. Changes apply to new checkouts only; historical orders remain unchanged.',
      });
      await loadSettings();
    } catch (err) {
      if (err?.status === 403) {
        setForbidden(true);
      }
      setSaveError(
        formatCatalogError(
          err,
          'Could not save store settings. Please refresh and try again.'
        )
      );
    } finally {
      saveLockRef.current = false;
      setSaving(false);
    }
  };

  if (!isAdmin || forbidden) {
    return (
      <div className="space-y-6">
        <div className="border-b border-border pb-5">
          <h1 className="font-display text-3xl font-semibold text-ink sm:text-4xl">
            Store Settings
          </h1>
        </div>
        <Card>
          <div
            role="alert"
            className="flex items-start gap-3 rounded-md border border-danger/25 bg-danger-soft px-4 py-4 text-sm text-danger"
          >
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <div>
              <p className="font-semibold">Access restricted</p>
              <p className="mt-1 text-xs">
                Store settings are restricted to Admin accounts.
              </p>
            </div>
          </div>
        </Card>
      </div>
    );
  }

  const previewBps = Number(draft?.defaultTaxRateBps);
  const previewPct =
    draft && /^\d+$/.test(String(draft.defaultTaxRateBps).trim()) && previewBps <= 10000
      ? formatTaxRatePercent(previewBps)
      : '—';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-5">
        <div>
          <h1 className="font-display text-3xl font-semibold text-ink sm:text-4xl">
            Store Settings
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm text-ink-muted">
            Configure runtime reservation windows, tax calculation basis, and guest or customer
            pickup limits. Updates apply only to future orders and never alter historical order
            snapshots.
          </p>
        </div>
        <Button type="button" variant="secondary" onClick={loadSettings} disabled={loading}>
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>Refresh</span>
        </Button>
      </div>

      <div className="flex items-start gap-3 rounded-lg border border-border bg-subtle/70 px-4 py-3 text-xs text-ink-muted">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
        <p>
          Only fields persisted in <code>store_settings</code> are editable here. Store display
          name, contact details, pickup address, and store timezone are not part of the current
          backend settings schema. Server secrets (Razorpay, Cloudinary, JWT, database, email keys)
          are never exposed.
        </p>
      </div>

      {feedback ? (
        <div
          role="status"
          className={`flex items-center justify-between gap-3 rounded-md border px-4 py-3 text-sm ${
            feedback.type === 'success'
              ? 'border-success/25 bg-success-soft text-success'
              : 'border-border bg-subtle text-ink'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-xs font-medium underline underline-offset-2"
          >
            Dismiss
          </button>
        </div>
      ) : null}

      <Card>
        {loading && !draft ? (
          <div role="status" aria-live="polite" className="space-y-4 py-4">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-12 animate-pulse rounded bg-subtle" />
            ))}
            <p className="text-xs text-ink-muted">Loading store settings...</p>
          </div>
        ) : !draft ? (
          <div
            role="alert"
            className="rounded-md border border-danger/25 bg-danger-soft px-4 py-4 text-sm text-danger"
          >
            <p className="font-medium">Store settings could not be loaded.</p>
            <p className="mt-1 text-xs">{error}</p>
            <button
              type="button"
              onClick={loadSettings}
              className="mt-3 text-xs font-medium underline underline-offset-2"
            >
              Try again
            </button>
          </div>
        ) : (
          <form onSubmit={handleReview} noValidate className="space-y-6">
            {error ? (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-danger/25 bg-danger-soft px-4 py-3 text-xs text-danger"
              >
                <div>
                  <p className="font-medium">Could not refresh store settings. Showing last loaded values.</p>
                  <p className="mt-0.5">{error}</p>
                </div>
                <button
                  type="button"
                  onClick={loadSettings}
                  className="font-medium underline underline-offset-2"
                >
                  Try again
                </button>
              </div>
            ) : null}

            <section className="space-y-4">
              <h2 className="border-b border-border pb-1.5 text-xs font-semibold uppercase tracking-wider text-ink-muted">
                Inventory Reservations &amp; Pickup Limits
              </h2>

              <div className="grid gap-4 sm:grid-cols-2">
                <Input
                  id={onlineTtlId}
                  label="Online Reservation TTL (minutes)"
                  type="text"
                  inputMode="numeric"
                  value={draft.onlineReservationTtlMinutes}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      onlineReservationTtlMinutes: e.target.value,
                    }))
                  }
                  error={fieldErrors.onlineReservationTtlMinutes}
                  hint={`Allowed: ${SETTING_LIMITS.onlineReservationTtlMinutes.min}–${SETTING_LIMITS.onlineReservationTtlMinutes.max} min`}
                  required
                />
                <Input
                  id={pickupTtlId}
                  label="Pay-at-Store TTL (hours)"
                  type="text"
                  inputMode="numeric"
                  value={draft.pickupReservationTtlHours}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      pickupReservationTtlHours: e.target.value,
                    }))
                  }
                  error={fieldErrors.pickupReservationTtlHours}
                  hint={`Allowed: ${SETTING_LIMITS.pickupReservationTtlHours.min}–${SETTING_LIMITS.pickupReservationTtlHours.max} hrs`}
                  required
                />
                <Input
                  id={guestCapId}
                  label="Max Active Guest Pickup Orders"
                  type="text"
                  inputMode="numeric"
                  value={draft.maxActiveGuestPickupOrders}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      maxActiveGuestPickupOrders: e.target.value,
                    }))
                  }
                  error={fieldErrors.maxActiveGuestPickupOrders}
                  hint={`Allowed: ${SETTING_LIMITS.maxActiveGuestPickupOrders.min}–${SETTING_LIMITS.maxActiveGuestPickupOrders.max} per contact`}
                  required
                />
                <Input
                  id={customerCapId}
                  label="Maximum Active Customer Pickup Orders"
                  type="text"
                  inputMode="numeric"
                  value={draft.maxActiveCustomerPickupOrders}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      maxActiveCustomerPickupOrders: e.target.value,
                    }))
                  }
                  error={fieldErrors.maxActiveCustomerPickupOrders}
                  hint={`Maximum number of active pay-at-store pickup orders allowed per registered customer at a time. (${SETTING_LIMITS.maxActiveCustomerPickupOrders.min}–${SETTING_LIMITS.maxActiveCustomerPickupOrders.max})`}
                  required
                />
              </div>
            </section>

            <section className="space-y-4">
              <h2 className="border-b border-border pb-1.5 text-xs font-semibold uppercase tracking-wider text-ink-muted">
                Tax Configuration
              </h2>
              <p className="text-xs text-ink-muted">
                Do not assume GST rates or inclusive pricing without accounting confirmation.
                Rates are stored in integer basis points (e.g. 1800 bps = 18.00%).
              </p>

              <div className="grid gap-4 sm:grid-cols-3">
                <div>
                  <label htmlFor={taxModeId} className="mb-1.5 block text-sm font-medium text-ink">
                    Tax Mode
                  </label>
                  <select
                    id={taxModeId}
                    value={draft.taxMode}
                    onChange={(e) => setDraft((prev) => ({ ...prev, taxMode: e.target.value }))}
                    className="block w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                  >
                    {TAX_MODES.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                  {fieldErrors.taxMode ? (
                    <p className="mt-1 text-xs text-danger">{fieldErrors.taxMode}</p>
                  ) : null}
                </div>

                <Input
                  id={taxLabelId}
                  label="Tax Label"
                  value={draft.taxLabel}
                  onChange={(e) => setDraft((prev) => ({ ...prev, taxLabel: e.target.value }))}
                  error={fieldErrors.taxLabel}
                  placeholder="Tax"
                  required
                />

                <div>
                  <Input
                    id={taxRateId}
                    label="Default Tax Rate (basis points)"
                    type="text"
                    inputMode="numeric"
                    value={draft.defaultTaxRateBps}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, defaultTaxRateBps: e.target.value }))
                    }
                    error={fieldErrors.defaultTaxRateBps}
                    hint={`0–10000 bps (Preview: ${previewPct})`}
                    required
                  />
                </div>
              </div>
            </section>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4 text-xs text-ink-muted">
              <div>
                <p>Last updated: {formatUtcDateTime(persisted?.updatedAt)}</p>
                {persisted?.updatedBy ? (
                  <p className="font-mono text-[11px]">Updated by: {persisted.updatedBy}</p>
                ) : null}
              </div>

              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    setDraft(toDraft(persisted));
                    setFieldErrors({});
                    setFeedback(null);
                  }}
                >
                  Reset
                </Button>
                <Button type="submit">Review Changes</Button>
              </div>
            </div>
          </form>
        )}
      </Card>

      <Dialog
        open={confirmOpen}
        title="Confirm Settings Update"
        description="These settings affect new checkouts immediately. Existing orders and snapshots remain unchanged."
        onClose={() => setConfirmOpen(false)}
        closeDisabled={saving}
        maxWidthClass="max-w-lg"
      >
        <div className="space-y-4">
          <div className="overflow-x-auto rounded-md border border-border">
            <table className="min-w-full divide-y divide-border text-left text-xs">
              <thead className="bg-canvas text-ink-muted">
                <tr>
                  <th className="px-3 py-2 font-medium">Setting</th>
                  <th className="px-3 py-2 font-medium">Current</th>
                  <th className="px-3 py-2 font-medium">New</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border bg-surface">
                {pendingDiff.map((row) => (
                  <tr key={row.key}>
                    <td className="px-3 py-2 font-medium text-ink">{row.label}</td>
                    <td className="px-3 py-2 text-ink-muted">{row.before}</td>
                    <td className="px-3 py-2 font-semibold text-accent">{row.after}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {saveError ? (
            <div
              role="alert"
              className="rounded-md border border-danger/25 bg-danger-soft px-3 py-2.5 text-xs text-danger"
            >
              {saveError}
            </div>
          ) : null}

          <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
            <Button
              type="button"
              variant="secondary"
              disabled={saving}
              onClick={() => setConfirmOpen(false)}
            >
              Cancel
            </Button>
            <Button type="button" disabled={saving} onClick={handleConfirmSave}>
              {saving ? 'Saving...' : 'Confirm & Save'}
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
