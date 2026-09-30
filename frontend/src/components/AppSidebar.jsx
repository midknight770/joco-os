import React from "react";
import { PanelLeft, PanelLeftClose } from "lucide-react";

function BrandMark() {
  return (
    <svg width="30" height="30" viewBox="0 0 24 24" fill="none" role="img" aria-label="JOCO" style={{ flexShrink: 0, display: "block" }}>
      <path
        d="M7 4.5 H17 A2.5 2.5 0 0 1 19.5 7 V12 A7.5 7.5 0 0 1 4.5 12 V7 A2.5 2.5 0 0 1 7 4.5 Z"
        stroke="#edb449"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <circle cx="9.2" cy="10.3" r="1.2" fill="#edb449" />
      <circle cx="14.8" cy="10.3" r="1.2" fill="#edb449" />
    </svg>
  );
}

export default function AppSidebar({ items, activeTab, onSelect, collapsed, onToggle }) {
  return (
    <aside className="jo-sidebar" data-collapsed={collapsed}>
      <div className="jo-sidebar-brand">
        <BrandMark />
        {!collapsed && (
          <div className="jo-brand-text">
            <h1>JOCO OS</h1>
            <span className="jo-brand-badge">Live Radar</span>
          </div>
        )}
      </div>

      <nav className="jo-sidebar-nav" aria-label="Primary">
        {items.map(({ key, Icon, label, count }) => (
          <button
            key={key}
            className="jo-sidebar-item"
            data-active={activeTab === key}
            aria-current={activeTab === key ? "page" : undefined}
            aria-label={collapsed ? label : undefined}
            title={label}
            onClick={() => onSelect(key)}
          >
            <span className="jo-sidebar-icon"><Icon size={16} strokeWidth={1.75} /></span>
            {!collapsed && <span className="jo-sidebar-label">{label}</span>}
            {!collapsed && count != null && <span className="jo-sidebar-count">{count}</span>}
          </button>
        ))}
      </nav>

      <div className="jo-sidebar-foot">
        <button
          className="jo-sidebar-item"
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          onClick={onToggle}
        >
          <span className="jo-sidebar-icon">
            {collapsed ? <PanelLeft size={16} strokeWidth={1.75} /> : <PanelLeftClose size={16} strokeWidth={1.75} />}
          </span>
          {!collapsed && <span className="jo-sidebar-label">Collapse</span>}
        </button>
      </div>
    </aside>
  );
}
