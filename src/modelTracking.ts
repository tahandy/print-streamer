import { createModelDataHook, printModelSource } from './printModel';
import { completedHeightByLayer, layerProgress } from './layerProgress.mjs';
import type { ReportedLayer } from './layerProgress.mjs';
import { usePrinter } from './printer';

export interface Filament { tool: number; color: string }
export interface PrintFilament extends Filament { label: string; sourceTools: number[] }
export interface ModelMetadata {
  name: string;
  baseUrl?: string;
  filaments: Filament[];
  objects?: {duplicateOf?: string | null; tools?: number[]}[];
  hasFilamentInterior?: boolean;
  excludedPrimeTowerSegments: number;
  objectCount?: number;
  uniqueObjectCount?: number;
  sourceSha256?: string;
  orderedLayerReports?: boolean;
  reportedLayers?: ReportedLayer[];
  layerHeightsMm?: number[];
}

export const useModelMetadata = createModelDataHook(async baseUrl => {
  const response = await fetch(baseUrl + '/dragon.json', {cache:'no-cache'});
  if (!response.ok) throw new Error('Model metadata unavailable');
  const model: ModelMetadata = await response.json();
  if (typeof model.name !== 'string' || !Array.isArray(model.filaments)) throw new Error('Invalid model metadata');
  return {...model, baseUrl, completedHeights:completedHeightByLayer(model)};
});

export function useModelTracking(enabled: boolean) {
  const {status, loading} = usePrinter();
  const source = printModelSource(status, loading);
  const record = useModelMetadata(source.baseUrl);
  const model = record?.data;
  const modelMessage = source.message ?? (record?.failed ? 'Model information unavailable' : '');
  const tracking = enabled && !loading ? layerProgress(model?.completedHeights, model?.sourceSha256, status)
    : {completedZMm: null, message: enabled ? 'Connecting to Moonraker…' : ''};
  return {model, status, ...tracking, baseUrl:source.baseUrl, modelMessage};
}
