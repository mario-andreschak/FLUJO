import type { FleetProvider, FleetSizePreset } from '@/shared/types/fleet';
import { dockerAdapter } from './docker';
import { flyAdapter } from './fly';
import { modalAdapter } from './modal';
import { runpodAdapter } from './runpod';
import type { FleetProviderAdapter } from './types';

const ADAPTERS: Record<FleetProvider, FleetProviderAdapter> = {
  docker: dockerAdapter,
  modal: modalAdapter,
  runpod: runpodAdapter,
  fly: flyAdapter,
};

export function adapterFor(provider: FleetProvider): FleetProviderAdapter {
  return ADAPTERS[provider];
}

export function allSizes(): Record<FleetProvider, FleetSizePreset[]> {
  return {
    docker: dockerAdapter.sizes(),
    modal: modalAdapter.sizes(),
    runpod: runpodAdapter.sizes(),
    fly: flyAdapter.sizes(),
  };
}
