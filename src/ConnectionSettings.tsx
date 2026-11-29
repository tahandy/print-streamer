import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Plug, X } from 'lucide-react';

type Addresses = { revision: number; moonrakerUrl: string; cameraUrl: string };

export function ConnectionSettings({ close, saved }: { close: () => void; saved: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [addresses, setAddresses] = useState<Addresses | null>(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setAddresses(null);
    setError('');
    setConflict(false);
    async function load() {
      const response = await fetch('/api/connections', { cache: 'no-store', signal: controller.signal });
      if (!response.ok) throw new Error('Could not load connection settings.');
      const settings: Addresses = await response.json();
      if (!controller.signal.aborted) setAddresses(settings);
    }
    void load().catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [reload]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!addresses || saving || conflict) return;
    setSaving(true);
    setError('');
    try {
      const response = await fetch('/api/connections', { method: 'PUT',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(addresses) });
      if (!response.ok) {
        setConflict(response.status === 409);
        const detail = await response.json().catch(() => ({}));
        throw new Error(detail.error || 'Could not save connection settings.');
      }
      saved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save connection settings.');
      setSaving(false);
    }
  }

  return <dialog ref={dialog} className="ed-connections" aria-labelledby="connection-title"
    onCancel={event => { event.preventDefault(); if (!saving) close(); }}>
    <form onSubmit={submit}>
      <div className="ed-connection-heading"><Plug size={20}/><h2 id="connection-title">Connections</h2>
        <button type="button" className="ed-icon-button" aria-label="Close connections" disabled={saving} onClick={close}><X size={17}/></button>
      </div>
      <p>These addresses apply to every scene on this PC, including the live OBS output.</p>
      {addresses ? <fieldset disabled={saving}>
        <label>Moonraker base URL<input type="url" required value={addresses.moonrakerUrl}
          placeholder="http://printer.local:7125/" onChange={e => setAddresses({ ...addresses, moonrakerUrl: e.target.value })}/></label>
        <label>Camera stream URL <span>MJPEG</span><input type="url" required value={addresses.cameraUrl}
          placeholder="http://camera.local:8080/?action=stream" onChange={e => setAddresses({ ...addresses, cameraUrl: e.target.value })}/></label>
      </fieldset> : !error && <p role="status">Loading addresses…</p>}
      {error && <p className="ed-connection-error" role="alert">{error}</p>}
      <div className="ed-connection-actions">
        {(conflict || (!addresses && error)) && <button className="ed-action" type="button" onClick={() => setReload(n => n + 1)}>Reload addresses</button>}
        <button className="ed-action" type="button" disabled={saving} onClick={close}>Cancel</button>
        <button className="ed-action primary" type="submit" disabled={!addresses || saving || conflict}>{saving ? 'Saving…' : 'Save connections'}</button>
      </div>
    </form>
  </dialog>;
}
