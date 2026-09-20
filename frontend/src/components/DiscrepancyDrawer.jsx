import React from 'react';

export default function DiscrepancyDrawer({
  isOpen,
  onClose,
  discrepancies = [],
  onSelectStation,
  onResolveDiscrepancy
}) {
  if (!isOpen) return null;

  return (
    <div style={{
      position: 'fixed',
      inset: 0,
      zIndex: 60,
      display: 'flex',
      justifyContent: 'flex-end',
      backgroundColor: 'rgba(0, 0, 0, 0.75)',
      backdropFilter: 'blur(6px)'
    }}>
      <div style={{
        width: '100%',
        maxWidth: '480px',
        backgroundColor: '#12161A',
        borderLeft: '1px solid rgba(255, 255, 255, 0.1)',
        padding: '24px',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        boxShadow: '-10px 0 30px rgba(0,0,0,0.8)'
      }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', overflowY: 'auto' }}>
          
          {/* Header */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.1)', paddingBottom: '14px' }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '18px' }}>⚠️</span>
                <h2 style={{ fontSize: '16px', fontWeight: '900', color: '#FFFFFF', margin: 0 }}>
                  Discrepancy & Triage Center
                </h2>
              </div>
              <p style={{ fontSize: '11px', color: '#8A96A3', margin: '4px 0 0 0' }}>
                {discrepancies.length} Active System Contradictions & Safety Holds
              </p>
            </div>
            <button
              onClick={onClose}
              style={{ background: '#181D24', border: '1px solid rgba(255,255,255,0.1)', color: '#FFFFFF', borderRadius: '8px', padding: '6px 10px', cursor: 'pointer' }}
            >
              ✕
            </button>
          </div>

          {/* Discrepancy Cards */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {discrepancies.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '40px 20px', color: '#8A96A3' }}>
                🎉 Zero operational contradictions! Fleet telemetry is in 100% consensus with ground truth.
              </div>
            ) : (
              discrepancies.map((d, index) => {
                const isCritical = d.severity === 'CRITICAL' || d.is_admin_locked;
                return (
                  <div
                    key={index}
                    style={{
                      borderRadius: '14px',
                      backgroundColor: '#181D24',
                      border: `1px solid ${isCritical ? 'rgba(239, 71, 111, 0.4)' : 'rgba(245, 158, 11, 0.3)'}`,
                      padding: '14px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '8px'
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontWeight: '800', color: '#FFFFFF', fontSize: '13px' }}>
                        Bike #{d.name || d.bike_name}
                      </span>
                      <span style={{
                        padding: '2px 8px',
                        borderRadius: '999px',
                        fontSize: '9px',
                        fontWeight: '800',
                        backgroundColor: isCritical ? 'rgba(239, 71, 111, 0.15)' : 'rgba(245, 158, 11, 0.15)',
                        color: isCritical ? '#EF476F' : '#F59E0B'
                      }}>
                        {d.type || (d.is_admin_locked ? 'SAFETY_HOLD' : 'CONTRADICTION')}
                      </span>
                    </div>

                    <p style={{ fontSize: '11px', color: '#94A3B8', margin: 0, lineHeight: '1.4' }}>
                      {d.contradiction_details || d.admin_lock_reason || 'Local human repair shielded against legacy Workshop status.'}
                    </p>

                    <div style={{ display: 'flex', gap: '8px', marginTop: '6px' }}>
                      {d.station_id && (
                        <button
                          onClick={() => { onSelectStation(d.station_id); onClose(); }}
                          style={{
                            flex: 1,
                            padding: '6px',
                            borderRadius: '8px',
                            backgroundColor: 'rgba(212, 255, 0, 0.1)',
                            border: '1px solid rgba(212, 255, 0, 0.3)',
                            color: '#D4FF00',
                            fontSize: '10px',
                            fontWeight: '700',
                            cursor: 'pointer'
                          }}
                        >
                          🎯 Jump Station #{d.station_id}
                        </button>
                      )}
                      <button
                        onClick={() => onResolveDiscrepancy(d.name || d.bike_name, 'FORCE_FUNCTIONAL')}
                        style={{
                          flex: 1,
                          padding: '6px',
                          borderRadius: '8px',
                          backgroundColor: '#20262E',
                          border: '1px solid rgba(255, 255, 255, 0.1)',
                          color: '#FFFFFF',
                          fontSize: '10px',
                          fontWeight: '700',
                          cursor: 'pointer'
                        }}
                      >
                        ✔ Confirm Functional
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Footer */}
        <button
          onClick={onClose}
          style={{
            width: '100%',
            marginTop: '16px',
            padding: '12px',
            borderRadius: '12px',
            backgroundColor: '#D4FF00',
            color: '#000000',
            fontWeight: '800',
            fontSize: '12px',
            border: 'none',
            cursor: 'pointer'
          }}
        >
          Close Triage Drawer
        </button>
      </div>
    </div>
  );
}
