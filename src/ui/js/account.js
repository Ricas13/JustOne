// Presentation helpers for provider account information.
import { badge, dateOnly, ago, esc } from "./core.js";

export const ACCOUNT_STATE_LABEL = {
  active: "Active", expiring: "Expiring", expired: "Expired", disabled: "Disabled / banned",
  auth_failed: "Auth failed", no_expiry: "No expiry", unsupported: "Unsupported", unknown: "Unknown",
};

export function accountBadge(acc) {
  if (!acc) return badge("grey", "Unknown");
  let label = acc.label;
  if (acc.state === "expiring" || acc.state === "active") label = ACCOUNT_STATE_LABEL[acc.state];
  return badge(acc.tone, label) + (acc.stale ? ` <span class="faint" title="Last successful check ${esc(acc.lastSuccessAt || "never")}">stale</span>` : "");
}

export function expiryCell(acc) {
  if (!acc?.info) return '<span class="faint">—</span>';
  if (acc.info.expiresAt) return `<span class="num">${esc(dateOnly(acc.info.expiresAt))}</span>`;
  if (acc.info.noExpiry) return '<span class="muted">No expiry</span>';
  return '<span class="faint">Unknown</span>';
}

export function remainingCell(acc) {
  if (!acc?.info?.expiresAt) return acc?.info?.noExpiry ? '<span class="muted">No expiry</span>' : '<span class="faint">—</span>';
  if (acc.state === "expired") return `<span class="tone-red">Expired</span>`;
  if (acc.hoursRemaining != null && acc.hoursRemaining < 24) return `<span class="tone-red num">${acc.hoursRemaining}h</span>`;
  return `<span class="tone-${esc(acc.tone)} num">${acc.daysRemaining} day${acc.daysRemaining === 1 ? "" : "s"}</span>`;
}

export function checkedCell(acc) {
  if (!acc?.lastAttemptAt) return '<span class="faint">never</span>';
  const failed = acc.lastError && acc.outcome !== "unsupported";
  return `<span title="${esc(acc.lastSuccessAt ? `Last success: ${acc.lastSuccessAt}` : "No successful check yet")}">${esc(ago(acc.lastAttemptAt))}</span>${failed ? `<span class="sub tone-amber" title="${esc(acc.lastError)}">${esc(acc.stale ? "failed · showing last known" : acc.lastError)}</span>` : ""}`;
}

const URGENT = { expired: 0, auth_failed: 1, disabled: 2, expiring: 3 };

// Alerts shown on the Overview: expired, failed, disabled and soon-to-expire accounts, most urgent first.
export function accountAlerts(providers, warnAmber = 30) {
  return (providers || [])
    .filter((p) => p.enabled !== false && p.accountInfo)
    .map((p) => ({ provider: p, acc: p.accountInfo }))
    .filter(({ acc }) => acc.state in URGENT && (acc.state !== "expiring" || (acc.daysRemaining ?? 99) <= warnAmber))
    .sort((a, b) => URGENT[a.acc.state] - URGENT[b.acc.state]
      || (a.acc.hoursRemaining ?? 1e9) - (b.acc.hoursRemaining ?? 1e9)
      || a.provider.name.localeCompare(b.provider.name));
}
