import React from "react";

export default function RouteModal({
  isOpen,
  onClose,
  routeManifest,
  dispatchParams,
  setDispatchParams,
  onRecalculate,
  loading
}) {
  if (!isOpen) return null;

  const steps = routeManifest?.manifest || routeManifest?.steps || [];
  const totalLifts = routeManifest?.total_lifts ?? routeManifest?.total_physical_lifts ?? 0;
  const maxCeiling = routeManifest?.max_lift_ceiling || dispatchParams.custom_max_lifts || 30;

  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 60, display: "flex", alignItems: "center", justifyContent: "center", backgroundColor: "rgba(0,0,0,0.85)", backdropFilter: "blur(8px)" }}>
      <div style={{ width: "92%", maxWidth: "940px", maxHeight: "90vh", backgroundColor: "#12161A", borderRadius: "24px", border: "1px solid rgba(212,255,0,0.3)", padding: "26px", display: "flex", flexDirection: "column", gap: "16px", overflow: "hidden", boxShadow: "0 25px 50px rgba(0,0,0,0.8)" }}>
        
        {/* Header */}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", borderBottom: "1px solid rgba(255,255,255,0.08)", paddingBottom: "12px" }}>
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <span style={{ fontSize: "10px", fontWeight: "bold", color: "#D4FF00", textTransform: "uppercase" }}>CVRP 8-Hour Dispatch Engine</span>
              <span style={{ padding: "2px 8px", fontSize: "9px", fontWeight: "bold", borderRadius: "999px", backgroundColor: "rgba(212,255,0,0.1)", color: "#D4FF00" }}>
                Ergonomic 30-Lift Cap
              </span>
            </div>
            <h2 style={{ fontSize: "19px", fontWeight: "900", color: "#FFFFFF", margin: "3px 0 0 0" }}>
              Optimized Route Manifest: {dispatchParams.associate_name}
            </h2>
          </div>
          <button onClick={onClose} style={{ background: "#181D24", border: "1px solid rgba(255,255,255,0.1)", color: "#FFFFFF", borderRadius: "8px", padding: "6px 12px", cursor: "pointer" }}>✕</button>
        </div>

        {/* 1. Controls Toolbar */}
        <div style={{ display: "grid", gridTemplateColumns: "1.2fr 1fr 1fr 1fr auto", gap: "10px", alignItems: "end", backgroundColor: "#181D24", padding: "14px 16px", borderRadius: "16px", border: "1px solid rgba(255,255,255,0.06)" }}>
          <div>
            <label style={{ fontSize: "10px", color: "#8A96A3", fontWeight: "bold", display: "block" }}>Vehicle Type</label>
            <select 
              value={dispatchParams.vehicle_type} 
              onChange={e => setDispatchParams({...dispatchParams, vehicle_type: e.target.value})}
              style={{ width: "100%", padding: "7px 8px", borderRadius: "8px", backgroundColor: "#12161A", border: "1px solid rgba(255,255,255,0.1)", color: "#FFFFFF", fontSize: "11px", outline: "none" }}
            >
              <option value="TRUCK">🚛 Box Truck (Max: 24)</option>
              <option value="UHAUL">🚐 U-Haul Fleet (Max: 11)</option>
              <option value="VAN">🚙 Service Van (Max: 9)</option>
            </select>
          </div>

          <div>
            <label style={{ fontSize: "10px", color: "#8A96A3", fontWeight: "bold", display: "block" }}>Assigned Driver</label>
            <input 
              type="text" 
              value={dispatchParams.associate_name} 
              onChange={e => setDispatchParams({...dispatchParams, associate_name: e.target.value})}
              style={{ width: "100%", padding: "7px 8px", borderRadius: "8px", backgroundColor: "#12161A", border: "1px solid rgba(255,255,255,0.1)", color: "#FFFFFF", fontSize: "11px", outline: "none" }}
            />
          </div>

          <div>
            <label style={{ fontSize: "10px", color: "#D4FF00", fontWeight: "bold", display: "block" }}>Initial Stock</label>
            <input 
              type="number" 
              value={dispatchParams.warehouse_functional_stock} 
              onChange={e => setDispatchParams({...dispatchParams, warehouse_functional_stock: e.target.value})}
              style={{ width: "100%", padding: "7px 8px", borderRadius: "8px", backgroundColor: "#12161A", border: "1px solid rgba(255,255,255,0.1)", color: "#FFFFFF", fontSize: "11px", outline: "none" }}
            />
          </div>

          <div>
            <label style={{ fontSize: "10px", color: "#8A96A3", fontWeight: "bold", display: "block" }}>Max Lifts Limit</label>
            <input 
              type="number" 
              value={dispatchParams.custom_max_lifts || 30} 
              onChange={e => setDispatchParams({...dispatchParams, custom_max_lifts: Number(e.target.value)})}
              style={{ width: "100%", padding: "7px 8px", borderRadius: "8px", backgroundColor: "#12161A", border: "1px solid rgba(255,255,255,0.1)", color: "#FFFFFF", fontSize: "11px", outline: "none" }}
            />
          </div>

          <button 
            onClick={onRecalculate}
            disabled={loading}
            style={{ padding: "8px 14px", borderRadius: "10px", backgroundColor: "#D4FF00", color: "#000000", fontWeight: "bold", fontSize: "11px", border: "none", cursor: "pointer", height: "33px" }}
          >
            {loading ? "Optimizing..." : "Re-Calculate"}
          </button>
        </div>

        {/* 2. Metrics Strip */}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", backgroundColor: "#0E1114", padding: "10px 16px", borderRadius: "12px", border: "1px solid rgba(255,255,255,0.04)", fontSize: "11px", color: "#8A96A3" }}>
          <span>Total Stops: <strong style={{ color: "#FFFFFF" }}>{steps.length} stops</strong></span>
          <span>Physical Lifts: <strong style={{ color: totalLifts >= maxCeiling ? "#EF476F" : "#D4FF00" }}>{totalLifts} / {maxCeiling} Max</strong></span>
          <span>Final Cargo: <strong style={{ color: "#00B4D8" }}>{routeManifest?.final_van_cargo || 0} bikes</strong></span>
        </div>

        {/* 3. Manifest Table */}
        <div style={{ flex: 1, overflowY: "auto", border: "1px solid rgba(255,255,255,0.06)", borderRadius: "14px" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", textAlign: "left", fontSize: "12px" }}>
            <thead style={{ backgroundColor: "#181D24", color: "#8A96A3", textTransform: "uppercase", fontSize: "10px", position: "sticky", top: 0 }}>
              <tr>
                <th style={{ padding: "10px 14px" }}>Step</th>
                <th style={{ padding: "10px 14px" }}>Action</th>
                <th style={{ padding: "10px 14px" }}>Target</th>
                <th style={{ padding: "10px 14px" }}>Details</th>
                <th style={{ padding: "10px 14px" }}>Van Load</th>
                <th style={{ padding: "10px 14px" }}>Lifts Accrued</th>
              </tr>
            </thead>
            <tbody>
              {steps.length === 0 ? (
                <tr>
                  <td colSpan="6" style={{ padding: "30px", textAlign: "center", color: "#8A96A3" }}>
                    No stops required. All in-field bikes and stations are balanced!
                  </td>
                </tr>
              ) : (
                steps.map((step, idx) => (
                  <tr key={idx} style={{ borderTop: "1px solid rgba(255,255,255,0.04)" }}>
                    <td style={{ padding: "12px 14px", fontWeight: "bold", color: "#D4FF00" }}>#{step.step || idx + 1}</td>
                    <td style={{ padding: "12px 14px" }}>
                      <span style={{
                        padding: "2px 8px",
                        borderRadius: "999px",
                        fontSize: "10px",
                        fontWeight: "bold",
                        backgroundColor: step.type === "DEPLOY_STOCK" ? "rgba(0,180,216,0.15)" : (step.type === "INSPECT_ON_SITE" ? "rgba(255,209,102,0.15)" : "rgba(239,71,111,0.15)"),
                        color: step.type === "DEPLOY_STOCK" ? "#00B4D8" : (step.type === "INSPECT_ON_SITE" ? "#FFD166" : "#EF476F")
                      }}>
                        {step.type}
                      </span>
                    </td>
                    <td style={{ padding: "12px 14px", color: "#FFFFFF", fontWeight: "bold" }}>{step.target}</td>
                    <td style={{ padding: "12px 14px", color: "#8A96A3" }}>{step.details}</td>
                    <td style={{ padding: "12px 14px", color: "#00E5FF", fontWeight: "bold" }}>{step.van_cargo || step.van_load || "-"}</td>
                    <td style={{ padding: "12px 14px", color: "#FFFFFF" }}>{step.total_lifts} lifts</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <button onClick={onClose} style={{ width: "100%", padding: "12px", borderRadius: "14px", backgroundColor: "#D4FF00", color: "#000000", fontWeight: "bold", fontSize: "12px", border: "none", cursor: "pointer" }}>
          Close Route Manifest
        </button>
      </div>
    </div>
  );
}