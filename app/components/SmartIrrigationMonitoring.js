"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Droplets, Thermometer, Gauge, Play, Square,
  RefreshCw, Activity, ShieldCheck
} from "lucide-react";
import { api } from "@/lib/api";

export function SmartIrrigationMonitoring({ farms = [], onChanged }) {
  const [data, setData] = useState({});
  const [history, setHistory] = useState({});
  const [busy, setBusy] = useState({});
  const [messages, setMessages] = useState({});

  const loadField = useCallback(async (fieldId) => {
    try {
      const [status, log] = await Promise.all([
        api(`/api/virtual-iot/pump/status?fieldId=${encodeURIComponent(fieldId)}`),
        api(`/api/virtual-iot/pump/history?fieldId=${encodeURIComponent(fieldId)}`)
      ]);
      setData(old => ({ ...old, [fieldId]: status }));
      setHistory(old => ({ ...old, [fieldId]: log.sessions || [] }));
    } catch (e) {
      setMessages(old => ({ ...old, [fieldId]: e.message }));
    }
  }, []);

  useEffect(() => {
    farms.forEach(f => {
      if (f.fieldId) loadField(f.fieldId);
    });
  }, [farms, loadField]);

  async function generateReading(fieldId) {
    setBusy(old => ({ ...old, [fieldId]: "reading" }));
    try {
      const result = await api("/api/virtual-iot/reading", {
        method: "POST",
        body: { fieldId, scenario: "normal" }
      });
      setData(old => ({
        ...old,
        [fieldId]: { ...old[fieldId], virtualReading: result.reading }
      }));
      setMessages(old => ({
        ...old,
        [fieldId]: "Simulated reading generated. It was not saved as a real sensor reading."
      }));
    } catch (e) {
      setMessages(old => ({ ...old, [fieldId]: e.message }));
    } finally {
      setBusy(old => ({ ...old, [fieldId]: "" }));
    }
  }

  async function pumpAction(fieldId, action) {
    setBusy(old => ({ ...old, [fieldId]: action }));
    try {
      const result = await api(`/api/virtual-iot/pump/${action}`, {
        method: "POST",
        body: { fieldId }
      });
      setMessages(old => ({ ...old, [fieldId]: result.message }));
      await loadField(fieldId);
      onChanged?.();
    } catch (e) {
      setMessages(old => ({ ...old, [fieldId]: e.message }));
      await loadField(fieldId);
    } finally {
      setBusy(old => ({ ...old, [fieldId]: "" }));
    }
  }

  const panel = {
    background: "#fff", border: "1px solid #e2e9e4",
    borderRadius: 14, padding: 18, minWidth: 0
  };
  const metricGrid = {
    display: "grid", gridTemplateColumns: "repeat(2,minmax(0,1fr))",
    gap: 10, marginTop: 14
  };
  const metric = {
    background: "#f5f7f5", borderRadius: 9, padding: 12
  };
  const button = {
    display: "inline-flex", alignItems: "center", gap: 7,
    border: 0, borderRadius: 8, padding: "10px 13px",
    cursor: "pointer", fontWeight: 600
  };
  const number = (v, unit = "") =>
    v == null || v === "" ? "—" : `${v}${unit}`;

  if (!farms.length) {
    return <div style={panel}>Please register a field first.</div>;
  }

  return (
    <div style={{ display: "grid", gap: 18 }}>
      <section style={{
        background: "#354f52", color: "white",
        borderRadius: 15, padding: 22
      }}>
        <h2 style={{ margin: 0, fontSize: 23 }}>
          Smart Irrigation &amp; Monitoring
        </h2>
        <p style={{ margin: "8px 0 0", fontSize: 14 }}>
          Field readings, water monitoring and pump activity
        </p>
        <p style={{ margin: "14px 0 0", fontSize: 13 }}>
          <ShieldCheck size={16} style={{ verticalAlign: "middle" }} /> 
          {" "}Simulation Mode — no physical sensors or pumps are connected.
        </p>
      </section>

      <div style={{
        background: "#f5f7f5", border: "1px solid #dce5df",
        borderRadius: 10, padding: 13, fontSize: 13, color: "#354f52"
      }}>
        Readings and pump actions on this page are software simulations.
        They do not measure actual field conditions, operate real equipment,
        or mark irrigation schedules as completed.
      </div>

      <div style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit,minmax(290px,1fr))",
        gap: 16
      }}>
        {farms.map(farm => {
          const id = farm.fieldId;
          const item = data[id] || {};
          const pump = item.pump || {};
          const reading = item.virtualReading;
          const running = Boolean(pump.isRunning);
          const isBusy = Boolean(busy[id]);

          return (
            <section key={id} style={panel}>
              <div style={{
                display: "flex", justifyContent: "space-between",
                alignItems: "center", gap: 8, flexWrap: "wrap"
              }}>
                <div>
                  <h3 style={{ margin: 0, color: "#354f52" }}>
                    {farm.fieldName || farm.name || "Registered field"}
                  </h3>
                  <p style={{ color: "#687a72", fontSize: 13, margin: "5px 0" }}>
                    {farm.crop || "Crop not specified"} · {farm.area ?? "—"} {farm.areaUnit || ""}
                  </p>
                </div>
                <span style={{
                  borderRadius: 20, padding: "6px 9px",
                  fontSize: 11, fontWeight: 700,
                  background: running ? "#fff0df" : "#eaf3ed",
                  color: running ? "#965b16" : "#52796f"
                }}>
                  {running ? "PUMP RUNNING" : "PUMP STOPPED"}
                </span>
              </div>

              <div style={metricGrid}>
                <div style={metric}>
                  <small><Droplets size={13} /> Tank level</small>
                  <h3>{number(item.waterLevel, "%")}</h3>
                </div>
                <div style={metric}>
                  <small><Gauge size={13} /> Pump flow</small>
                  <h3>{number(item.pumpFlowRate, ` ${item.pumpFlowUnit || ""}`)}</h3>
                </div>
                <div style={metric}>
                  <small><Activity size={13} /> Water used</small>
                  <h3>{number(pump.waterUsedLitres, " L")}</h3>
                </div>
                <div style={metric}>
                  <small>Current status</small>
                  <h3>{running ? "Running" : "Stopped"}</h3>
                </div>
              </div>

              <div style={{ marginTop: 18 }}>
                <strong style={{ color: "#354f52" }}>Simulated sensor readings</strong>
                <button
                  style={{ ...button, background: "#e8f0eb", color: "#354f52", marginLeft: 8 }}
                  disabled={isBusy}
                  onClick={() => generateReading(id)}
                >
                  <RefreshCw size={14} />
                  {busy[id] === "reading" ? "Generating..." : "Generate reading"}
                </button>

                {reading ? (
                  <div style={metricGrid}>
                    <div style={metric}>Soil moisture<strong style={{ display: "block" }}>{number(reading.soilMoisture, "%")}</strong></div>
                    <div style={metric}><Thermometer size={13} /> Soil temperature<strong style={{ display: "block" }}>{number(reading.soilTemperature, " °C")}</strong></div>
                    <div style={metric}>Air temperature<strong style={{ display: "block" }}>{number(reading.airTemperature, " °C")}</strong></div>
                    <div style={metric}><Droplets size={13} /> Humidity<strong style={{ display: "block" }}>{number(reading.humidity, "%")}</strong></div>
                  </div>
                ) : (
                  <p style={{ color: "#687a72", fontSize: 13 }}>
                    Generate a reading to preview simulated sensor values.
                  </p>
                )}
              </div>

              <div style={{
                display: "flex", gap: 9, flexWrap: "wrap", marginTop: 18
              }}>
                <button
                  style={{ ...button, background: "#52796f", color: "white" }}
                  disabled={isBusy || running}
                  onClick={() => pumpAction(id, "start")}
                >
                  <Play size={14} /> {busy[id] === "start" ? "Starting..." : "Start pump"}
                </button>
                <button
                  style={{ ...button, background: "#f4e9e7", color: "#934b42" }}
                  disabled={isBusy || !running}
                  onClick={() => pumpAction(id, "stop")}
                >
                  <Square size={14} /> {busy[id] === "stop" ? "Stopping..." : "Stop pump"}
                </button>
              </div>

              {messages[id] && (
                <p role="status" style={{
                  background: "#f5f7f5", padding: 10,
                  borderRadius: 8, fontSize: 13, color: "#354f52"
                }}>
                  {messages[id]}
                </p>
              )}

              <div style={{ borderTop: "1px solid #e5ebe6", marginTop: 18, paddingTop: 12 }}>
                <strong style={{ fontSize: 14, color: "#354f52" }}>
                  Recent pump activity
                </strong>
                {(history[id] || []).length === 0 ? (
                  <p style={{ fontSize: 13, color: "#687a72" }}>No pump activity yet.</p>
                ) : (history[id] || []).slice(0, 5).map(entry => (
                  <div key={entry.id} style={{
                    display: "flex", justifyContent: "space-between",
                    gap: 8, padding: "8px 0", fontSize: 12,
                    borderBottom: "1px solid #edf0ed"
                  }}>
                    <span>{entry.action === "started" ? "Pump started" : "Pump stopped"}</span>
                    <span>{entry.waterUsedLitres ? `${entry.waterUsedLitres} L` : "—"}</span>
                    <span>{entry.createdAt ? new Date(entry.createdAt).toLocaleString() : ""}</span>
                  </div>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
