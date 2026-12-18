/*
 * Codes read by the shop floor. Pure: used by the server and by the browser (QR reader, forms).
 * - Step QR: 14 digits (13 random + check digit), drawn by the database (mrp.random_code(14)).
 * - License plate: 11 digits (10 random + check digit), drawn by the database (mrp.random_code(11)).
 * - Location: letters, digits, "_" and "-" (M01_A, ENTRADA_PINTURA), always with a letter.
 * The check digit follows GTIN (mod 10, weights 3 and 1 from the right), the same rule as mrp.check_digit,
 * so a mistyped digit or two swapped neighbours are refused before any lookup.
 */

export const STEP_CODE_LENGTH = 14;
export const PLATE_CODE_LENGTH = 11;
export const LOCATION_CODE_PATTERN = /^(?=.*[A-Z])[A-Z0-9_-]{2,30}$/;

/** GTIN check digit of a string of digits. */
export function checkDigit(body: string): number {
  let sum = 0;
  for (let i = 0; i < body.length; i += 1) {
    const digit = body.charCodeAt(body.length - 1 - i) - 48;
    sum += digit * (i % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10;
}

/** Digits only, with the right length and a matching check digit. */
export function isValidCode(code: string, length: number): boolean {
  if (code.length !== length || !/^[1-9]\d+$/.test(code)) return false;
  return checkDigit(code.slice(0, -1)) === Number(code.at(-1));
}

/** "48219930147562" → "4821 9930 1475 62": easier to read aloud and to type. */
export function groupCode(code: string): string {
  return code.replace(/(\d{4})(?=\d)/g, '$1 ');
}

export const normalizeLocationCode = (value: string): string => value.trim().toUpperCase();

export type ScanResult =
  | { kind: 'step'; code: string }
  | { kind: 'plate'; code: string }
  | { kind: 'location'; code: string }
  | { kind: 'order'; id: number }
  | { kind: 'invalid'; reason: string };

/** What a QR (or a typed code) points to. Links printed by the system are recognised by their path. */
export function classifyScan(raw: string): ScanResult {
  const text = raw.trim();
  if (!text) return { kind: 'invalid', reason: 'Nada foi lido.' };
  const path = pathOf(text);
  if (path !== null) return classifyPath(path);
  const digits = text.replace(/[\s.-]/g, '');
  if (/^\d+$/.test(digits)) return classifyDigits(digits);
  const location = normalizeLocationCode(text);
  if (LOCATION_CODE_PATTERN.test(location)) return { kind: 'location', code: location };
  return { kind: 'invalid', reason: 'Código não reconhecido.' };
}

function pathOf(text: string): string | null {
  if (!/^https?:\/\//i.test(text)) return null;
  try {
    return new URL(text).pathname;
  } catch {
    return null;
  }
}

function classifyPath(path: string): ScanResult {
  const step = path.match(/^\/apontar\/(\d+)\/?$/);
  if (step?.[1]) return classifyDigits(step[1], 'step');
  const plate = path.match(/^\/placas\/(\d+)\/?$/);
  if (plate?.[1]) return classifyDigits(plate[1], 'plate');
  const location = path.match(/^\/enderecos\/([A-Za-z0-9_-]+)\/?$/);
  if (location?.[1]) return { kind: 'location', code: normalizeLocationCode(location[1]) };
  const order = path.match(/^\/ordens\/(\d+)\/?$/);
  if (order?.[1]) return { kind: 'order', id: Number(order[1]) };
  return { kind: 'invalid', reason: 'Este QR não é do sistema (etapa, placa ou endereço).' };
}

const OLD_OR_SHORT = 'Código antigo ou incompleto: o QR da etapa tem 14 dígitos (reimprima a OP) e a placa tem 11.';

function classifyDigits(digits: string, expected?: 'step' | 'plate'): ScanResult {
  const kind = digits.length === STEP_CODE_LENGTH ? 'step' : digits.length === PLATE_CODE_LENGTH ? 'plate' : null;
  if (!kind) return { kind: 'invalid', reason: OLD_OR_SHORT };
  if (expected && kind !== expected) return { kind: 'invalid', reason: OLD_OR_SHORT };
  const length = kind === 'step' ? STEP_CODE_LENGTH : PLATE_CODE_LENGTH;
  if (!isValidCode(digits, length)) return { kind: 'invalid', reason: 'Código digitado errado (o dígito verificador não confere).' };
  return { kind, code: digits };
}

/** Link of a personal note: only an address inside the system (/ordens/12), never another site or a script. */
export const NOTE_LINK_PATTERN = /^\/(?!\/)[A-Za-z0-9/_?=&.%-]*$/;
