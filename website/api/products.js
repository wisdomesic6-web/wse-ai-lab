/* Vercel serverless entrypoint → reuses the Netlify products-catalog handler. */
const adapt = require("../lib/netlify-adapter.js");
const { handler } = require("../netlify/functions/products.js");
module.exports = adapt(handler);
