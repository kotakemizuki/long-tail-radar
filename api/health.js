'use strict';

module.exports = (req, res) => {
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  res.status(200).json({ ok: true, configured: Boolean(process.env.COINGECKO_API_KEY) });
};
