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

/** Absolute link to report a step (14 random digits): what the QR on the printed order opens. */
export const stepLink = (qrCode: string): string => `${window.location.origin}/apontar/${qrCode}`;

/** Absolute link of a license plate (11 digits) and of a location: what their labels open. */
export const plateLink = (code: string): string => `${window.location.origin}/placas/${code}`;
export const locationLink = (code: string): string => `${window.location.origin}/enderecos/${encodeURIComponent(code)}`;
