"use client";
import { Loader2, AlertTriangle, Inbox, CheckCircle2, Info, Leaf } from "lucide-react";
import { ResponsiveContainer, AreaChart, Area, YAxis } from "recharts";
import { LocalizedText, LocalizedContent } from "./LanguageTools";

export const Spinner = ({ label = "Loading…" }) => (
  <div className="ag-loading" role="status"><Loader2 className="ag-spin" size={20} /><span><LocalizedText text={label} /></span></div>
);
export const Skeleton = ({ h = 90 }) => <div className="ag-skeleton" style={{ height: h }} aria-hidden="true" />;
export const ErrorBox = ({ message, onRetry }) => (
  <div className="ag-state ag-state-error" role="alert"><AlertTriangle size={22} /><div><b><LocalizedText text="Something went wrong" /></b><LocalizedText text={message} as="p" /></div>
    {onRetry && <button className="secondary-button" onClick={onRetry}><LocalizedText text="Try again" /></button>}</div>
);
export const Empty = ({ icon: Icon = Inbox, title, children, action }) => (
  <div className="ag-state"><Icon size={26} /><div><b><LocalizedText text={title} /></b>{children && <p><LocalizedContent>{children}</LocalizedContent></p>}</div>{action}</div>
);
export const Notice = ({ type = "info", children }) => {
  const Icon = type === "success" ? CheckCircle2 : type === "warn" ? AlertTriangle : Info;
  return <div className={`ag-notice ag-notice-${type}`} role={type === "warn" ? "alert" : "status"}><Icon size={18} /><div><LocalizedContent>{children}</LocalizedContent></div></div>;
};
export const Pill = ({ tone = "neutral", children, icon: Icon }) => <span className={`ag-pill ag-pill-${tone}`}>{Icon && <Icon size={13} />}<LocalizedContent>{children}</LocalizedContent></span>;
export const SectionHead = ({ icon: Icon, title, hint, children }) => (
  <div className="ag-section-head"><div className="ag-section-title">{Icon && <span className="ag-icon-chip"><Icon size={18} /></span>}<div><h1>{title}</h1>{hint && <p className="muted">{hint}</p>}</div></div><div className="ag-actions">{children}</div></div>
);
export const FRESH_TONE = { fresh: "good", aging: "warn", stale: "bad", missing: "neutral" };

/** Chips to pick ONE field inside a page that works on a single field (weather, history, assistant). Not shown when there is only one. */
export const FieldChips = ({ farms, value, onChange, allowNone, always = false, label = "Choose a field", noneLabel = "General" }) => (
  farms.length > 1 || allowNone || always ? (
    <div className="ag-chips" role="tablist" aria-label={label}>
      {allowNone && <button role="tab" aria-selected={!value} className={`ag-chip ${!value ? "on" : ""}`} onClick={() => onChange("")}>{noneLabel}</button>}
      {farms.map((f) => <button key={f.fieldId} role="tab" aria-selected={value === f.fieldId} className={`ag-chip ${value === f.fieldId ? "on" : ""}`} onClick={() => onChange(f.fieldId)}><Leaf size={13} /> {f.nickname || f.fieldName}</button>)}
    </div>) : null
);

/** Small moisture trend with no axes: used on cards. */
export const Spark = ({ data, dataKey = "moisture", color = "#2f9e5b", height = 54 }) => (
  data && data.length > 1 ? (
    <div className="ag-spark" aria-label="Soil moisture trend, last 24 hours"><ResponsiveContainer width="100%" height={height}><AreaChart data={data} margin={{ top: 4, right: 0, left: 0, bottom: 0 }}>
      <YAxis hide domain={[0, 100]} /><Area type="monotone" dataKey={dataKey} stroke={color} fill={`${color}33`} strokeWidth={2} isAnimationActive={false} connectNulls /></AreaChart></ResponsiveContainer></div>
  ) : <div className="ag-spark ag-spark-empty">Trend appears after two readings in 24 hours</div>
);

/** Moisture gauge bar with the soil's own dry/ok marks. */
export const MoistureBar = ({ value, tone }) => (
  <div className={`ag-bar ag-bar-${tone}`} role="img" aria-label={`Soil moisture ${value ?? "unknown"} percent`}><div style={{ width: `${Math.min(100, Math.max(0, Number(value) || 0))}%` }} /></div>
);
