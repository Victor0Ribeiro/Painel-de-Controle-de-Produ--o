import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

/** QR code as an inline image. `value` is usually a full URL so any phone camera can open it. */
export function Qr({ value, size = 96, title }: { value: string; size?: number; title?: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    QRCode.toDataURL(value, { margin: 0, width: size * 2, errorCorrectionLevel: 'M' })
      .then((url) => { if (active) setSrc(url); })
      .catch(() => { if (active) setSrc(null); });
    return () => { active = false; };
  }, [value, size]);
  return src ? <img className="qr" src={src} width={size} height={size} alt={title ?? value} title={title} /> : <span style={{ display: 'inline-block', width: size, height: size }} />;
}

/** Absolute link to report a step: what the QR on the printed order opens. */
export const stepLink = (operationId: number): string => `${window.location.origin}/apontar/${operationId}`;
