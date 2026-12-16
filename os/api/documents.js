const adapt = require("../lib/netlify-adapter.js");
const { handler } = require("../netlify/functions/documents.js");
module.exports = adapt(handler);
