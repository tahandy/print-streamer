import { useEffect, useState } from 'react';
import type { PrinterStatus } from './printer';
import { telemetryMessage } from './telemetryMessage.mjs';

export function printModelSource(status: PrinterStatus | null, loading: boolean, {showIdleSample = false} = {}) {
  if (loading) return {message:'Checking current print…'};
  const hasPrint = ['printing', 'paused', 'complete'].includes(status?.job.state ?? '');
  if (!hasPrint && showIdleSample) return {baseUrl:'/model'};
  if (!status?.connected) return {message:telemetryMessage(status)};
  if (!hasPrint) return {message:'Waiting for a print'};
  if (status.model?.state === 'ready' && status.model.baseUrl) return {baseUrl:status.model.baseUrl};
  return {message:status.model?.message ?? 'Waiting for print model…'};
}

// Share in-flight reads between the inspector, preview and widgets. Retain
// only the most recent result, since slice data can be large.
export function createModelDataHook<T>(read: (baseUrl: string) => Promise<T>) {
  const pending = new Map<string, Promise<T>>();
  let last: {key:string; data:T} | undefined;
  return function useModelData(key?: string): {data?:T; failed?:boolean} | undefined {
    const [result, setResult] = useState<{key:string; data?:T; failed?:boolean}>();
    useEffect(() => {
      if (!key) return;
      const url = key;
      let active = true, timer: number;
      function load() {
        if (last?.key === url) { setResult(last); return; }
        let request = pending.get(url);
        if (!request) {
          request = read(url).finally(() => pending.delete(url));
          pending.set(url, request);
        }
        request.then(data => {
          if (active) { last = {key:url, data}; setResult(last); }
        }).catch(() => {
          if (active) { setResult({key:url, failed:true}); timer = window.setTimeout(load, 10000); }
        });
      }
      load();
      return () => { active = false; window.clearTimeout(timer); };
    }, [key]);
    return key && result?.key === key ? result : key && last?.key === key ? last : undefined;
  };
}
