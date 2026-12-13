const adapt = require("../lib/netlify-adapter.js");
const { handler } = require("../netlify/functions/prospecting.js");
module.exports = adapt(handler);
