// Pure input rules shared by the browser and the market UI regression tests.
(() => {
  function externalUrl(value) {
    if (typeof value !== 'string') return null;
    try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password ? url.href : null; }
    catch { return null; }
  }
  function imageUrl(value) {
    if (typeof value === 'string' && /^\/api\/market\/listings\/lst_[A-Za-z0-9]+\/image(?:\?v=[A-Za-z0-9_-]+)?$/.test(value)) return value;
    return externalUrl(value);
  }
  function bidCents(value, minimum = 1) {
    if (typeof value !== 'string' || value.length > 20 || !/^\d+(?:\.\d{1,2})?$/.test(value.trim())) return null;
    const [whole, fraction = ''] = value.trim().split('.');
    const amount = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
    if (amount > BigInt(Number.MAX_SAFE_INTEGER) || amount < 1n) return null;
    const cents = Number(amount);
    return Number.isSafeInteger(minimum) && cents >= minimum ? cents : null;
  }
  const rules = Object.freeze({externalUrl, imageUrl, bidCents});
  if (typeof module !== 'undefined' && module.exports) module.exports = rules;
  else globalThis.DigiMarketData = rules;
})();
