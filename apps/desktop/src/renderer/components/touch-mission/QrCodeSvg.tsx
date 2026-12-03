import { useMemo } from 'react';
import { encodeQrCode } from './qr-code';

interface QrCodeSvgProps {
  value: string;
  label?: string;
}

const QUIET_ZONE = 4;

/**
 * Crisp vector ISO QR Code sized responsively for 13"-16" MacBooks (~200-232px,
 * ~3.8-4.5cm physical) while staying compact on 7" handhelds (~180px).
 */
export function QrCodeSvg({ value, label }: QrCodeSvgProps) {
  const pathData = useMemo(() => {
    try {
      const qr = encodeQrCode(value);
      const parts: string[] = [];
      for (let r = 0; r < qr.size; r++) {
        for (let c = 0; c < qr.size; c++) {
          if (qr.modules[r * qr.size + c]) {
            parts.push(`M${c + QUIET_ZONE},${r + QUIET_ZONE}h1v1h-1z`);
          }
        }
      }
      return {
        viewSize: qr.size + QUIET_ZONE * 2,
        d: parts.join(''),
      };
    } catch {
      return null;
    }
  }, [value]);

  if (!pathData) return null;

  return (
    <div
      className="mx-auto rounded-2xl bg-white p-2.5 shadow-lg border border-white/80 flex items-center justify-center"
      style={{
        width: 'clamp(180px, 24vmin, 232px)',
        height: 'clamp(180px, 24vmin, 232px)',
      }}
    >
      <svg
        viewBox={`0 0 ${pathData.viewSize} ${pathData.viewSize}`}
        className="w-full h-full block"
        shapeRendering="crispEdges"
        role="img"
        aria-label={label ?? value}
      >
        <rect width={pathData.viewSize} height={pathData.viewSize} fill="#ffffff" />
        <path d={pathData.d} fill="#000000" />
      </svg>
    </div>
  );
}
