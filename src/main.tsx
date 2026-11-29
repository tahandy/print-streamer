import { lazy, Suspense, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createWriter, getScene } from './api';
import type { SceneRecord } from './api';
import { starterScene, type Scene } from './scene';
import { SceneView } from './SceneView';
import './base.css';

const Editor = lazy(() => import('./Editor').then(module => ({default: module.Editor})));

function Message({text, retry}: {text: string; retry?: boolean}) {
  return <main className="app-message"><img src="/mark.svg" width="38" height="38" alt="" />
    <h1>Print Streamer</h1><p>{text}</p>{retry && <a href={location.pathname}>Reload scene</a>}</main>;
}

function Workspace() {
  const [loaded, setLoaded] = useState<{record: SceneRecord, writer: ReturnType<typeof createWriter>}>();
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    getScene('draft', undefined, controller.signal).then(result => {
      if (result) setLoaded({record:result.record, writer:createWriter(result.record)});
    }).catch(error => {if (!controller.signal.aborted) setError(error.message);});
    return () => controller.abort();
  }, []);
  if (error) return <Message text={error} retry />;
  if (!loaded) return <Message text="Opening your scene…" />;
  return <Suspense fallback={<Message text="Opening the editor…" />}>
    <Editor initialScene={loaded.record.scene ?? starterScene} {...loaded.writer} />
  </Suspense>;
}

function Broadcast({ preview }: { preview: boolean }) {
  const [scene, setScene] = useState<Scene>();
  const [error, setError] = useState('');
  const [viewport, setViewport] = useState([window.innerWidth, window.innerHeight]);
  useEffect(() => {
    const resize = () => setViewport([window.innerWidth, window.innerHeight]);
    window.addEventListener('resize', resize);
    const controller = new AbortController();
    let timer: number;
    let tag: string | undefined;
    async function refresh() {
      try {
        const result = await getScene(preview ? 'draft' : 'published', tag, controller.signal);
        if (result) {
          tag = result.etag;
          setScene(result.record.scene ?? starterScene);
        }
        setError('');
      } catch (e) {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Unable to load the scene.');
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(refresh, 2500);
      }
    }
    void refresh();
    return () => {
      controller.abort(); clearTimeout(timer);
      window.removeEventListener('resize', resize);
    };
  }, [preview]);
  if (!scene) return error ? <Message text={error} retry /> : null;
  const scale = Math.min(viewport[0] / scene.width, viewport[1] / scene.height);
  return <main className="broadcast" aria-label={preview ? 'Draft preview' : 'Published scene'}>
    <div className="broadcast-frame" style={{width:scene.width * scale, height:scene.height * scale}}>
      <SceneView scene={scene} scale={scale} />
    </div></main>;
}

const path = location.pathname.replace(/\/+$/, '');
const isViewer = path === '/live' || path === '/preview';
document.title = `${isViewer ? (path === '/live' ? 'Live scene' : 'Draft preview') : 'Scene editor'} · Print Streamer`;
createRoot(document.getElementById('root')!).render(isViewer ? <Broadcast preview={path === '/preview'} /> : <Workspace />);
