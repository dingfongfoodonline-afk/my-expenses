/* My Money v1.8.7: on-device receipt OCR. Tesseract.js + English/Thai data ship with the app
   and run in a Web Worker on this phone — nothing is uploaded. Loaded lazily on first scan. */
(function (root) {
  'use strict';
  const BASE = new URL('lib/tesseract/', (root.document && root.document.baseURI) || root.location.href).href;
  let worker = null, loading = null;

  function loadScript(src) {
    return new Promise((res, rej) => {
      if (root.Tesseract) return res();
      const s = root.document.createElement('script');
      s.src = src; s.async = true;
      s.onload = () => res();
      s.onerror = () => rej(new Error('Couldn’t load the on-device scanner.'));
      root.document.head.appendChild(s);
    });
  }
  function label(m) {
    if (!m || !m.status) return 'Scanning…';
    const map = { loading: 'Loading scanner…', 'loading tesseract core': 'Loading scanner…', initializing: 'Starting scanner…', 'initializing tesseract': 'Starting scanner…', 'loading language traineddata': 'Loading languages…', 'initializing api': 'Starting scanner…', recognizing: 'Reading the receipt…' };
    const pct = m.progress != null ? ' ' + Math.round(m.progress * 100) + '%' : '';
    return (map[m.status] || 'Scanning…') + (m.status === 'recognizing' || (m.progress && m.progress < 1) ? pct : '');
  }
  async function load(onProgress) {
    if (worker) return worker;
    if (loading) return loading;
    loading = (async () => {
      if (onProgress) onProgress('Loading scanner…');
      await loadScript(BASE + 'tesseract.min.js');
      if (!root.Tesseract || !root.Tesseract.createWorker) throw new Error('Scanner didn’t start.');
      const w = await root.Tesseract.createWorker('eng+tha', 1, {
        workerPath: BASE + 'worker.min.js',
        corePath: BASE,
        langPath: BASE,
        workerBlobURL: false,
        logger: m => { if (onProgress) onProgress(label(m)); }
      });
      worker = w;
      return w;
    })();
    try { return await loading; } catch (e) { loading = null; throw e; }
  }
  async function recognize(blob, onProgress) {
    if (!blob) throw new Error('No photo to scan.');
    const w = await load(onProgress);
    if (onProgress) onProgress('Reading the receipt…');
    const { data } = await w.recognize(blob);
    const parsed = (root.Logic && root.Logic.parseReceipt) ? root.Logic.parseReceipt(data.text || '') : { amount: null, date: null, text: data.text || '' };
    return { amount: parsed.amount, date: parsed.date, text: parsed.text || data.text || '', confidence: data.confidence };
  }
  root.OCR = { load, recognize, ready: () => !!worker };
})(self);
