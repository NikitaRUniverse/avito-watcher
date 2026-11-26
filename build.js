#!/usr/bin/env node
/**
 * Builds an installable Firefox extension (.xpi) into dist/.
 * Usage: node build.js
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = __dirname;
const DIST = path.join(ROOT, "dist");
const SOURCES = [
  "manifest.json",
  "background/background.js",
  "content/content.js",
  "shared/storage.js",
  "popup/popup.html",
  "popup/popup.js",
  "options/options.html",
  "options/options.js",
  "icons/icon-16.png",
  "icons/icon-32.png",
  "icons/icon-48.png",
  "icons/icon-128.png",
  "icons/icon-16-gray.png",
  "icons/icon-32-gray.png",
  "icons/icon-48-gray.png",
  "icons/icon-128-gray.png"
];

const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
const version = manifest.version || "0.0.0";
const outputName = `avito-tracker-v${version}.xpi`;

// Validate manifest and referenced files exist.
for (const file of SOURCES) {
  if (!fs.existsSync(path.join(ROOT, file))) {
    console.error(`Missing file referenced in build: ${file}`);
    process.exit(1);
  }
}

fs.mkdirSync(DIST, { recursive: true });

// Clean previous builds of this project.
for (const entry of fs.readdirSync(DIST)) {
  if (entry.startsWith("avito-tracker-")) {
    fs.rmSync(path.join(DIST, entry), { recursive: true, force: true });
  }
}

// Stage a flat copy of the extension files into a temp dir.
const stage = fs.mkdtempSync(path.join(os.tmpdir(), "avito-tracker-"));
for (const file of SOURCES) {
  const dest = path.join(stage, file);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(path.join(ROOT, file), dest);
}

// Zip the staged files with their relative paths at the archive root.
const outputPath = path.join(DIST, outputName);
execFileSync("zip", ["-r", "-q", outputPath, ...SOURCES], { cwd: stage });

fs.rmSync(stage, { recursive: true, force: true });
console.log(`Built ${outputPath}`);