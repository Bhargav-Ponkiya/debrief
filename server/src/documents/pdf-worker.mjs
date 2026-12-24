// Runs in a worker thread: a hostile or huge PDF can only stall or crash this thread, not live calls.
// Plain JavaScript so that it runs the same from source and from dist/ (build.mjs copies it).
import { parentPort, workerData } from 'node:worker_threads';
import { getDocumentProxy } from 'unpdf';

const { data, maxPages, maxChars } = workerData;
try {
  const pdf = await getDocumentProxy(new Uint8Array(data), { verbosity: 0 });
  if (pdf.numPages > maxPages) {
    parentPort.postMessage({ error: 'too_long' });
  } else {
    const pages = [];
    let chars = 0;
    for (let n = 1; n <= pdf.numPages && chars <= maxChars; n++) {
      const page = await pdf.getPage(n);
      const { items } = await page.getTextContent();
      let text = '';
      let lastY = null;
      let lastHeight = 0;
      for (const item of items) {
        if (typeof item.str !== 'string') continue;
        const y = item.transform[5];
        // A vertical gap clearly bigger than the line height starts a new paragraph.
        if (lastY !== null && item.str.trim() && Math.abs(lastY - y) > Math.max(lastHeight, item.height) * 1.7) text = `${text.trimEnd()}\n\n`;
        text += item.str + (item.hasEOL ? '\n' : '');
        if (item.str.trim()) {
          lastY = y;
          lastHeight = item.height;
        }
      }
      chars += text.length;
      pages.push(text);
      page.cleanup();
    }
    parentPort.postMessage({ pages });
  }
} catch (err) {
  parentPort.postMessage({ error: 'unreadable', detail: String(err?.name ?? 'Error') });
}
