import React, { useEffect, useState } from 'react';

import { Check, Copy, RefreshCw } from 'lucide-react';
import { formatWhen } from '../utils/geo.js';

const API_BASE = '/api/v1';

function Field({ label, value, mono }) {
  return (
    <div style={{
      display: 'flex', justifyContent: 'space-between', gap: '12px',
      padding: '8px 0', borderBottom: '1px solid rgba(206, 205, 195,0.05)',
      fontSize: '12px',
    }}>
      <span style={{ color: '#9b9587', flexShrink: 0 }}>{label}</span>
      <span style={{
        color: '#cecdc3', textAlign: 'right', wordBreak: 'break-word',
        fontFamily: mono ? 'var(--jo-font-mono)' : 'inherit',
      }}>{value ?? '—'}</span>
    </div>
  );
}

function Tag({ label, ok }) {
  return (
    <span style={{
      padding: '2px 8px', borderRadius: '999px', fontSize: '9px', fontWeight: 800,
      backgroundColor: ok ? 'rgba(135, 154, 57,0.12)' : 'rgba(206, 205, 195,0.06)',
      color: ok ? '#879a39' : '#9b9587',
    }}>{label}</span>
  );
}

export default function UserDrawer({ user, onClose, onSelectBike }) {
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);

  const userId = user?.id;

  const load = (refresh) => {
    if (!userId) return;
    setLoading(true);
    fetch(`${API_BASE}/users/${userId}?refresh=${refresh ? 'true' : 'false'}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d) setDetail(d); })
      .catch(() => {})
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    setDetail(null);
    load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  if (!user) return null;

  const d = detail || user;
  const suspended = (d.account_status || '').toUpperCase() === 'SUSPENDED';
  const docsOk = (d.identity_verification_status || '').toUpperCase() === 'SUCCESS';
  const fullName = d.name || `${d.first_name || ''} ${d.last_name || ''}`.trim() || '—';

  const copyContact = () => {
    const text = `${fullName} · ${d.email || ''} · ${d.phone || ''}`.trim();
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div className="jo-glass-veil" style={{
      position: 'fixed', inset: 0, zIndex: 64, display: 'flex',
      justifyContent: 'flex-end',
    }}>
      <div className="jo-sheet" style={{
        width: '100%', maxWidth: '560px', padding: '24px',
        display: 'flex', flexDirection: 'column', justifyContent: 'space-between',
        overflow: 'hidden',
      }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', overflowY: 'auto' }}>
          <div style={{
            display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start',
            borderBottom: '1px solid rgba(206, 205, 195,0.1)', paddingBottom: '14px',
          }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '18px' }}>👤</span>
                <h2 style={{ fontSize: '16px', fontWeight: 700, color: '#FFFFFF', margin: 0, fontFamily: 'var(--jo-font-mono)' }}>
                  {fullName}
                </h2>
              </div>
              <p style={{ fontSize: '11px', color: '#9b9587', margin: '4px 0 0 0' }}>
                {d.email || 'no email'} · {d.phone || 'no phone'}
                {loading && <span style={{ color: '#4385be' }}> · refreshing…</span>}
              </p>
              <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap', marginTop: '8px' }}>
                <Tag label={suspended ? 'Suspended' : 'Active'} ok={!suspended} />
                {d.suspension_code && <Tag label={d.suspension_code} ok={false} />}
                <Tag label="Email verified" ok={d.email_verified} />
                <Tag label="Phone verified" ok={d.phone_verified} />
                <Tag label="ID verified" ok={d.identity_verified} />
                <Tag label={`Docs: ${d.identity_verification_status || '—'}`} ok={docsOk} />
              </div>
            </div>
            <button aria-label="Close" onClick={onClose} style={{
              background: '#282726', border: '1px solid rgba(206, 205, 195,0.1)',
              color: '#FFFFFF', borderRadius: '8px', padding: '6px 10px', cursor: 'pointer',
            }}>✕</button>
          </div>

          {suspended && d.suspension_notes && (
            <div style={{
              backgroundColor: 'rgba(209, 77, 65,0.08)', border: '1px solid rgba(209, 77, 65,0.3)',
              borderRadius: '12px', padding: '10px 12px', fontSize: '11px', color: '#e8705f',
            }}>
              <strong>Suspension note:</strong> {d.suspension_notes}
            </div>
          )}

          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <button
              onClick={() => load(true)}
              disabled={loading}
              style={{
                flex: 1, minWidth: '130px', padding: '8px', borderRadius: '8px',
                backgroundColor: 'rgba(67, 133, 190,0.12)', border: '1px solid rgba(67, 133, 190,0.3)',
                color: '#4385be', fontSize: '11px', fontWeight: 800,
                cursor: loading ? 'wait' : 'pointer',
              }}
            >
              {loading ? (<><RefreshCw size={12} strokeWidth={1.75} className="jo-spin" /> Refreshing…</>) : (<><RefreshCw size={12} strokeWidth={1.75} /> Refresh from legacy</>)}
            </button>
            <button
              onClick={copyContact}
              style={{
                flex: 1, minWidth: '130px', padding: '8px', borderRadius: '8px',
                backgroundColor: '#343331', border: '1px solid rgba(206, 205, 195,0.1)',
                color: '#FFFFFF', fontSize: '11px', fontWeight: 800, cursor: 'pointer',
              }}
            >
              {copied ? (<><Check size={12} strokeWidth={1.75} /> Copied</>) : (<><Copy size={12} strokeWidth={1.75} /> Copy contact</>)}
            </button>
          </div>

          <div>
            <div style={{
              fontSize: '11px', fontWeight: 800, color: '#4385be',
              textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: '6px',
            }}>
              Details
            </div>
            <Field label="Full Name" value={fullName} />
            <Field label="User ID" value={`#${d.id}`} mono />
            <Field label="Email" value={d.email} />
            <Field label="Phone number" value={d.phone} />
            <Field label="Branch" value={d.home_branch_id ? `#${d.home_branch_id}` : '—'} />
            <Field label="Date of Birth" value={d.date_of_birth ? formatWhen(d.date_of_birth) : '—'} />
            <Field label="Registered" value={d.registered_at ? formatWhen(d.registered_at) : '—'} />
            <Field label="First rental" value={d.first_rental_at || d.first_rental_started_at ? formatWhen(d.first_rental_at || d.first_rental_started_at) : '—'} />
            <Field label="Last login" value={d.last_login ? formatWhen(d.last_login) : '—'} />
            <Field label="Partner" value={d.partner_name} />
            <Field
              label="Outstanding debt"
              value={
                d.outstanding_debt
                  ? <strong style={{ color: '#da702c' }}>${Number(d.outstanding_debt).toFixed(2)}</strong>
                  : '$0.00'
              }
            />
          </div>

          <div>
            <div style={{
              fontSize: '11px', fontWeight: 800, color: '#8b7ec8',
              textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: '6px',
            }}>
              Account & compliance
            </div>
            <Field label="Helmet + Vest" value={d.received_helmet_vest ? 'Received' : '—'} />
            <Field label="Terms & Conditions" value={d.signed_terms ? 'Accepted' : '—'} />
            <Field label="Privacy Policy" value={d.signed_terms ? 'Accepted' : '—'} />
            <Field label="Notifications" value={d.notifications_on ? 'On' : 'Off'} />
            <Field label="Commands blocked" value={d.commands_blocked ? 'Yes' : 'No'} />
            <Field label="Registration" value={d.registration_status} />
            <Field label="Total rentals" value={d.rentals_count ?? '—'} />
          </div>

          {d.recent_rentals && d.recent_rentals.length > 0 && (
            <div>
              <div style={{
                fontSize: '11px', fontWeight: 800, color: '#3aa99f',
                textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: '6px',
              }}>
                Rental activity (latest {d.recent_rentals.length})
              </div>
              {d.recent_rentals.map((r) => {
                const active = r.status === 'ACTIVE';
                return (
                  <div key={r.id} style={{
                    display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                    gap: '10px', padding: '8px 10px', marginBottom: '6px',
                    backgroundColor: '#282726', borderRadius: '10px',
                    border: active ? '1px solid rgba(135, 154, 57,0.25)' : '1px solid rgba(206, 205, 195,0.06)',
                  }}>
                    <div style={{ fontSize: '11px' }}>
                      <span style={{ fontFamily: 'var(--jo-font-mono)', color: '#9b9587' }}>#{r.id}</span>{' '}
                      <strong
                        style={{ color: '#FFFFFF', cursor: r.bike_name ? 'pointer' : 'default' }}
                        onClick={() => {
                          if (r.bike_id && onSelectBike) {
                            onSelectBike(r.bike_id);
                            onClose();
                          }
                        }}
                      >
                        {r.bike_name || '—'}
                      </strong>
                      <div style={{ fontSize: '10px', color: '#6f6e69' }}>
                        {r.started_at ? formatWhen(r.started_at) : '—'}
                        {r.duration_minutes ? ` · ${r.duration_minutes}m` : ''}
                        {r.distance_meters ? ` · ${(r.distance_meters / 1000).toFixed(1)} km` : ''}
                      </div>
                    </div>
                    <span style={{
                      padding: '2px 8px', borderRadius: '999px', fontSize: '9px', fontWeight: 800,
                      backgroundColor: active ? 'rgba(135, 154, 57,0.12)' : 'rgba(206, 205, 195,0.06)',
                      color: active ? '#879a39' : '#9b9587',
                    }}>
                      {r.status || '—'}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <button onClick={onClose} style={{
          width: '100%', marginTop: '16px', padding: '12px', borderRadius: '12px',
          backgroundColor: '#edb449', color: '#000000', fontWeight: 650,
          fontSize: '12px', border: 'none', cursor: 'pointer',
        }}>
          Close
        </button>
      </div>
    </div>
  );
}
