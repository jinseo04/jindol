#!/usr/bin/env node
const path = require('node:path');
const { runCli } = require('./src/cli/run');

runCli(process.argv.slice(2), {
  connectionFile: path.join(__dirname, 'data', 'connection.json'),
  out: (s) => console.log(s),
  err: (s) => console.error(s),
}).then((code) => {
  process.exitCode = code;
});
