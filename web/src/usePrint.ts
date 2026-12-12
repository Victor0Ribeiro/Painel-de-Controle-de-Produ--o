import { useEffect } from 'react';

/**
 * While `active`, the page prints only the `.print-portal` element rendered under <body>
 * (see the printing-report rules in styles.css): sets the document title (the PDF's file name),
 * opens the print dialog — where "Salvar como PDF" lives — and cleans up when it closes.
 */
export function usePrint(active: boolean, title: string, onDone: () => void): void {
  useEffect(() => {
    if (!active) return undefined;
    const previousTitle = document.title;
    document.title = title;
    document.body.classList.add('printing-report');
    window.addEventListener('afterprint', onDone);
    const frame = requestAnimationFrame(() => window.print());
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('afterprint', onDone);
      document.body.classList.remove('printing-report');
      document.title = previousTitle;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);
}
