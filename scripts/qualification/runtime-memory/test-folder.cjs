'use strict';
const { after } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const evidence = process.env.FLUJO_QUALIFICATION_TEST_EVIDENCE;
const made = [];
after(() => { for (const folder of made) fs.rmSync(folder, { recursive: true, force: true }); });

/** A folder for one test, removed after the file ends unless FLUJO_QUALIFICATION_TEST_EVIDENCE asks to keep it there. */
exports.testFolder = (prefix) => {
  const folder = fs.mkdtempSync(path.join(evidence ?? fs.realpathSync(os.tmpdir()), prefix));
  if (!evidence) made.push(folder);
  return folder;
};
