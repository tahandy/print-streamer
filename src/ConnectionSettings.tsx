import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Plug, X } from 'lucide-react';

type Addresses = { revision: number; moonrakerUrl: string; cameraUrl: string };

function ConnectionField({ kind, value, onChange }: {
  kind: 'moonraker' | 'camera'; value: string; onChange: (value: string) => void;
}) {
  const isCamera = kind === 'camera';
  const [status, setStatus] = useState<{ phase: 'testing' | 'ok' | 'error'; message: string } | null>(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const image = useRef<HTMLImageElement>(null);
  const request = useRef<AbortController>();
  useEffect(() => () => request.current?.abort(), []);

  useEffect(() => {
    const img = image.current;
    if (!img || !previewUrl) return;
    function fail() {
      setPreviewUrl('');
      setStatus({ phase: 'error', message: 'Could not display the camera feed. Check the MJPEG stream URL.' });
    }
    function checkFrame() {
      if (!img?.naturalWidth || !img.naturalHeight) return;
      clearInterval(sample);
      clearTimeout(timeout);
      setStatus({ phase: 'ok', message: 'Live preview · ' + img.naturalWidth + ' × ' + img.naturalHeight });
      img.removeEventListener('load', checkFrame);
    }
    // Some browsers decode multipart frames before firing an image load event.
    const sample = window.setInterval(checkFrame, 200);
    const timeout = window.setTimeout(fail, 12000);
    img.addEventListener('load', checkFrame);
    img.addEventListener('error', fail);
    img.src = previewUrl;
    return () => {
      clearInterval(sample);
      clearTimeout(timeout);
      img.removeEventListener('load', checkFrame);
      img.removeEventListener('error', fail);
      img.removeAttribute('src');
    };
  }, [previewUrl]);

  function reset() {
    request.current?.abort();
    setPreviewUrl('');
    setStatus(null);
  }

  async function test() {
    reset();
    const controller = new AbortController();
    request.current = controller;
    setStatus({ phase: 'testing', message: isCamera ? 'Opening camera preview…' : 'Checking Moonraker…' });
    try {
      const response = await fetch('/api/connections/test/' + kind, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: value }), signal: controller.signal,
      });
      const result = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok) throw new Error(result.error || 'Connection test failed.');
      if (isCamera) setPreviewUrl(result.previewUrl);
      else setStatus({ phase: 'ok', message: 'Connected to Moonraker ' + result.version +
        (result.klippyState ? ' · Klipper ' + result.klippyState : '') });
    } catch (e) {
      if (!controller.signal.aborted) setStatus({ phase: 'error', message: e instanceof Error ? e.message : 'Connection test failed.' });
    }
  }

  return <div className="ed-connection-field">
    <div className="ed-connection-label">
      <label htmlFor={kind + '-url'}>{isCamera ? <>Camera stream URL <span>MJPEG</span></> : 'Moonraker base URL'}</label>
      <button type="button" className="ed-action" disabled={!value.trim() || (status?.phase === 'testing' && !previewUrl)}
        aria-label={previewUrl ? 'Stop camera preview' : 'Test ' + (isCamera ? 'camera' : 'Moonraker') + ' connection'}
        onClick={previewUrl ? reset : test}>{previewUrl ? 'Stop preview' : 'Test connection'}</button>
    </div>
    <input id={kind + '-url'} type="url" required value={value}
      placeholder={isCamera ? 'http://camera.local:8080/?action=stream' : 'http://printer.local:7125/'}
      onChange={e => { reset(); onChange(e.target.value); }}/>
    {status && <p className={'ed-connection-result ' + status.phase} role="status">{status.message}</p>}
    {previewUrl && <img className="ed-camera-preview" ref={image} hidden={status?.phase !== 'ok'} alt="Live camera preview"/>}
  </div>;
}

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
      <p>Saving these addresses updates every scene on this PC, including the live OBS output.</p>
      {addresses ? <fieldset disabled={saving}>
        <ConnectionField kind="moonraker" value={addresses.moonrakerUrl} onChange={moonrakerUrl => setAddresses({ ...addresses, moonrakerUrl })}/>
        <ConnectionField kind="camera" value={addresses.cameraUrl} onChange={cameraUrl => setAddresses({ ...addresses, cameraUrl })}/>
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
