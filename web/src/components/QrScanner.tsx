import { useEffect, useRef, useState } from 'react';

/*
 * Camera QR reader that works on iPhone and Android.
 * - Chrome/Android: the native BarcodeDetector, when it supports QR.
 * - iPhone (any browser), Firefox, desktop: jsQR on frames copied to a canvas (loaded only when needed).
 * The video needs playsInline + muted or iOS opens it full screen / refuses to play.
 */

interface Detector { detect: (source: CanvasImageSource) => Promise<Array<{ rawValue: string }>> }
interface DetectorCtor {
  new (options: { formats: string[] }): Detector;
  getSupportedFormats?: () => Promise<string[]>;
}
type Decode = (frame: HTMLVideoElement) => Promise<string | null>;
type JsQr = (data: Uint8ClampedArray, width: number, height: number, options?: { inversionAttempts?: 'dontInvert' | 'onlyInvert' | 'attemptBoth' | 'invertFirst' }) => { data: string } | null;

const SCAN_INTERVAL_MS = 180;
const MAX_FRAME_WIDTH = 720;
const REPEAT_WINDOW_MS = 2500;

async function nativeDecoder(): Promise<Decode | null> {
  const Ctor = (window as unknown as { BarcodeDetector?: DetectorCtor }).BarcodeDetector;
  if (!Ctor) return null;
  try {
    const formats = (await Ctor.getSupportedFormats?.()) ?? ['qr_code'];
    if (!formats.includes('qr_code')) return null;
    const detector = new Ctor({ formats: ['qr_code'] });
    return async (frame) => (await detector.detect(frame))[0]?.rawValue ?? null;
  } catch {
    return null;
  }
}

async function canvasDecoder(): Promise<Decode> {
  // jsQR is CommonJS: depending on the bundler the function is the default export or its `.default`.
  const loaded = (await import('jsqr')) as unknown as { default: JsQr | { default: JsQr } };
  const jsQR: JsQr = typeof loaded.default === 'function' ? loaded.default : loaded.default.default;
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  return async (frame) => {
    if (!context || frame.videoWidth === 0) return null;
    const scale = Math.min(1, MAX_FRAME_WIDTH / frame.videoWidth);
    canvas.width = Math.round(frame.videoWidth * scale);
    canvas.height = Math.round(frame.videoHeight * scale);
    context.drawImage(frame, 0, 0, canvas.width, canvas.height);
    const image = context.getImageData(0, 0, canvas.width, canvas.height);
    return jsQR(image.data, image.width, image.height, { inversionAttempts: 'attemptBoth' })?.data ?? null;
  };
}

function cameraError(error: unknown): string {
  if (!window.isSecureContext) return 'A câmera só funciona com o site em https.';
  const name = error instanceof DOMException ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'A câmera foi bloqueada. No iPhone: Ajustes › Safari › Câmera › Permitir. No Android: toque no cadeado ao lado do endereço › Permissões › Câmera.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'Nenhuma câmera encontrada neste aparelho.';
  if (name === 'NotReadableError') return 'A câmera está em uso por outro app. Feche-o e tente de novo.';
  return 'Não foi possível abrir a câmera. Digite o código abaixo.';
}

/**
 * Live camera preview that calls `onScan` with the text of each QR found.
 * The same text is not repeated within a couple of seconds, so one QR triggers once.
 */
export function QrScanner({ onScan, paused = false }: { onScan: (text: string) => void; paused?: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  const handler = useRef(onScan);
  handler.current = onScan;
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (paused) return undefined;
    let stream: MediaStream | null = null;
    let timer = 0;
    let stopped = false;
    let last = { text: '', at: 0 };

    const loop = (decode: Decode) => {
      const tick = async () => {
        if (stopped) return;
        const frame = video.current;
        if (frame && frame.readyState >= 2) {
          const text = await decode(frame).catch(() => null);
          const now = Date.now();
          if (text && !stopped && (text !== last.text || now - last.at > REPEAT_WINDOW_MS)) {
            last = { text, at: now };
            handler.current(text);
          }
        }
        if (!stopped) timer = window.setTimeout(() => void tick(), SCAN_INTERVAL_MS);
      };
      void tick();
    };

    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia) { setError(cameraError(null)); return; }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        });
      } catch (err) {
        setError(cameraError(err));
        return;
      }
      if (stopped || !video.current) { stream.getTracks().forEach((t) => t.stop()); return; }
      video.current.srcObject = stream;
      await video.current.play().catch(() => undefined);
      const decode = (await nativeDecoder()) ?? (await canvasDecoder());
      if (stopped) return;
      setReady(true);
      loop(decode);
    };
    void start();

    return () => {
      stopped = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
      setReady(false);
    };
  }, [paused]);

  if (error) return <p className="error-box" style={{ margin: 0 }}>{error}</p>;
  return (
    <div className="scan-box">
      <video ref={video} className="scan-video" muted playsInline autoPlay />
      <div className="scan-frame" aria-hidden="true" />
      {!ready && !paused && <div className="scan-hint">Abrindo a câmera…</div>}
      {paused && <div className="scan-hint">Câmera pausada</div>}
    </div>
  );
}
