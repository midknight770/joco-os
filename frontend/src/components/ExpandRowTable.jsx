import React from 'react';

/**
 * Scrollable telemetry table with expandable inset detail panels.
 * Shared by the triage drawers so they all read the same way.
 */
export default function ExpandRowTable({
  headers,
  columns,
  rows,
  rowKey,
  renderCells,
  renderDetail,
  expandedKey,
  onToggle,
  emptyText = 'Nothing to show.',
}) {
  return (
    <div className="jo-panel" style={{ overflowY: 'auto', overflowX: 'hidden' }}>
      <div
        className="jo-thead"
        style={{
          gridTemplateColumns: columns,
          padding: '9px 12px',
          background: 'var(--jo-surface-2)',
          position: 'sticky',
          top: 0,
          zIndex: 1,
        }}
      >
        {headers.map((h, i) => (
          <span key={i}>{h}</span>
        ))}
      </div>

      {rows.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '36px 20px', color: 'var(--jo-subtle)', fontSize: '12px' }}>
          {emptyText}
        </div>
      ) : (
        rows.map((row) => {
          const key = rowKey(row);
          const open = expandedKey === key;
          return (
            <div key={key}>
              <div
                className="jo-row"
                onClick={() => onToggle(open ? null : key)}
                style={{
                  gridTemplateColumns: columns,
                  border: 'none',
                  borderTop: '1px solid var(--jo-border)',
                  borderRadius: 0,
                  background: open ? 'var(--jo-surface-2)' : 'transparent',
                  cursor: 'pointer',
                }}
              >
                {renderCells(row)}
              </div>
              {open && (
                <div
                  style={{
                    margin: '10px 12px 12px',
                    padding: '10px 12px',
                    borderRadius: '10px',
                    background: 'var(--jo-bg)',
                    border: '1px solid var(--jo-border)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '10px',
                  }}
                >
                  {renderDetail(row)}
                </div>
              )}
            </div>
          );
        })
      )}
    </div>
  );
}
