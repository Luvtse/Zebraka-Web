export function formatCurrencyMinor(amountMinor: number, currency: string): string {
  const code = (currency || "ETB").toUpperCase();
  const major = amountMinor / 100;
  if (code === "ETB") {
    return `${major.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ETB`;
  }
  if (code === "USD") {
    return `$${major.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  return `${major.toFixed(2)} ${code}`;
}

export function formatUsd(amount: number): string {
  return `$${amount.toLocaleString("en-US", {
    minimumFractionDigits: amount > 0 && amount < 0.01 ? 4 : 2,
    maximumFractionDigits: 4,
  })}`;
}

export function formatNumber(n: number): string {
  return n.toLocaleString("en-US");
}

export function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function shortId(id: string | null | undefined, length = 10): string {
  if (!id) return "—";
  return id.length > length ? `${id.slice(0, length)}…` : id;
}

export function statusColorClass(status: string): string {
  const s = status.toLowerCase();
  if (
    ["active", "succeeded", "committed", "completed", "resolved", "approved"].includes(s)
  ) {
    return "text-emerald-700";
  }
  if (["pending", "created", "in_review", "open", "pending_deletion", "draft", "released"].includes(s)) {
    return "text-amber-700";
  }
  if (["failed", "expired", "suspended", "deleted", "reversed", "inactive"].includes(s)) {
    return "text-red-700";
  }
  return "text-slate-600";
}

export function humanizeLabel(value: string): string {
  return value
    .replaceAll("_", " ")
    .toLowerCase()
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}
