import { create } from 'zustand';
import { CARTO_KEY_SERVICE, GOOGLE_3D_TILES_KEY_SERVICE } from '../../shared/map-layers';

const MAP_KEYS_REV_STORAGE_KEY = 'ardudeck:map-keys-rev';

interface MapKeysState {
  carto: boolean;
  /** True when a Google Photorealistic 3D Tiles API key is stored in the OS keychain. */
  google3dTiles: boolean;
  /** In-memory copy of the keychain key for 3D Tiles requests (never persisted to localStorage). */
  google3dTilesKey: string;
  /** Refresh keys from main process; pass broadcast=true after saving to notify detached windows. */
  refresh: (broadcast?: boolean) => Promise<void>;
}

export const useMapKeysStore = create<MapKeysState>((set) => ({
  carto: false,
  google3dTiles: false,
  google3dTilesKey: '',
  refresh: async (broadcast = false) => {
    if (typeof window === 'undefined') return;
    const [cartoRes, googleRes] = await Promise.all([
      window.electronAPI?.getApiKey?.(CARTO_KEY_SERVICE),
      window.electronAPI?.getApiKey?.(GOOGLE_3D_TILES_KEY_SERVICE),
    ]);
    set({
      carto: !!cartoRes?.hasKey,
      google3dTiles: !!googleRes?.hasKey,
      google3dTilesKey: googleRes?.hasKey ? googleRes.key : '',
    });
    if (broadcast) {
      try {
        localStorage.setItem(MAP_KEYS_REV_STORAGE_KEY, String(Date.now()));
      } catch {
        // ignore storage restrictions
      }
    }
  },
}));

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === MAP_KEYS_REV_STORAGE_KEY) {
      void useMapKeysStore.getState().refresh(false);
    }
  });
}

void useMapKeysStore.getState().refresh();
