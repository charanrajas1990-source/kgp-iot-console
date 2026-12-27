const { getDefaultConfig } = require('expo/metro-config');
const path = require('node:path');
const config = getDefaultConfig(__dirname);
const shared = path.resolve(__dirname, '../packages/shared');
// The rules, device types and formats are the website's own files, not copies.
config.watchFolders = [...(config.watchFolders ?? []), shared];
config.resolver.extraNodeModules = { ...config.resolver.extraNodeModules, '@kgp/shared': shared };
module.exports = config;
