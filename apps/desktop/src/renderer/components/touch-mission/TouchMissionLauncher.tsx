import { Hand } from 'lucide-react';
import { useNavigationStore } from '../../stores/navigation-store';
import { useTouchMissionStore } from '../../stores/touch-mission-store';
import { useTouchLanHostBridge } from './touch-lan-host';
import { TouchMissionOverlay } from './TouchMissionOverlay';
import { useTouchStrings } from './touch-strings';

export function TouchMissionLauncher() {
  useTouchLanHostBridge();
  const isOpen = useTouchMissionStore((s) => s.isOpen);
  const open = useTouchMissionStore((s) => s.open);
  const currentView = useNavigationStore((s) => s.currentView);
  const s = useTouchStrings();

  if (isOpen) {
    return <TouchMissionOverlay />;
  }

  if (currentView !== 'mission') {
    return null;
  }

  return (
    <button
      type="button"
      onClick={open}
      style={{ touchAction: 'manipulation' }}
      className="fixed bottom-11 right-4 z-[900] h-11 px-4 rounded-full bg-sky-600/95 hover:bg-sky-500 text-white text-xs font-semibold shadow-xl shadow-sky-950/50 border border-sky-300/40 backdrop-blur-md flex items-center gap-2 active:scale-95 transition"
    >
      <Hand className="w-4 h-4" />
      <span>{s.launcherButton}</span>
    </button>
  );
}
