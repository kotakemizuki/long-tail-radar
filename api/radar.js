'use strict';

const { radarPayload } = require('../server');

module.exports = async (req, res) => {
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.status(405).json({ error: 'Method not allowed. This is a read-only screen.' });
    return;
  }
  try {
    res.status(200).json(await radarPayload());
  } catch (err) {
    res.status(502).json({
      configured: true,
      error: 'CoinGecko request failed. Check the API key plan and rate limit, then retry.',
      status: err.status || null
    });
  }
};
