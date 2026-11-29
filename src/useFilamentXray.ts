import { useEffect, useMemo, useState } from 'react';
import type { Group } from 'three';
import type { Widget } from './scene';
import type { ModelMetadata } from './modelTracking';
import { acquireModel } from './modelAsset';
import type { PrinterStatus } from './printer';
import { printAssignments, printPalette, visibleFilaments } from './filamentCycle.mjs';

export function useFilamentXray(widget: Widget, model: ModelMetadata | undefined, status: PrinterStatus | null) {
  // Polls return new objects even when only temperatures changed. Keep the
  // rendered palette stable until the print's actual assignments change.
  const assignments = JSON.stringify(printAssignments(model, status));
  const {filaments, colors} = useMemo(() => printPalette(visibleFilaments(model, widget.hideDuplicates), JSON.parse(assignments)),
    [model, widget.hideDuplicates, assignments]);
  const reason = !model ? 'Loading model information…'
    : filaments.length < 2 ? '3D X-ray needs two filaments on the visible objects.'
    : !model.hasFilamentInterior || !model.sourceSha256 ? 'Regenerate this model to enable 3D X-ray.'
    : !widget.rotating ? 'Turn on Auto-rotate to use 3D X-ray.' : '';
  const hash = !reason && widget.filamentXray ? model?.sourceSha256 : undefined;
  const baseUrl = model?.baseUrl;
  const [result, setResult] = useState<{hash: string; scene?: Group; error?: string}>();
  useEffect(() => {
    setResult(undefined);
    if (!hash || !baseUrl) return;
    let active = true;
    const plate = acquireModel(baseUrl + '/dragon.glb.gz');
    const interior = acquireModel(baseUrl + '/dragon-filaments.glb.gz');
    Promise.all([plate.scene, interior.scene]).then(([base, parts]) => {
      if (!active) return;
      if (base.userData.sourceSha256 !== hash || parts.userData.sourceSha256 !== hash ||
          parts.userData.filamentInteriorVersion !== 1 || !parts.children.length ||
          !parts.children.every(node => Number.isInteger(node.userData.tool))) {
        throw new Error('Interior geometry does not match the prepared model.');
      }
      setResult({hash, scene: parts});
    }).catch(() => {
      if (active) setResult({hash, error: 'Matching interior geometry is unavailable. Showing the full-color model.'});
    });
    return () => { active = false; plate.release(); interior.release(); };
  }, [hash, baseUrl]);
  const current = hash && result?.hash === hash ? result : undefined;
  return {filaments, colors, scene: current?.scene, reason,
    message: reason || current?.error || (hash && !current ? 'Loading filament geometry…' : '')};
}
