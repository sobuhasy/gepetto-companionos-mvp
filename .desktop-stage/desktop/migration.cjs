'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { constants } = require('node:fs');

const MIGRATION_FILES = Object.freeze([
  'data/ltm/memories.jsonl',
  'data/dashboard/tasks.json',
  'data/companion/generated-profile.json',
  'data/companion/presentation.json',
]);

function inside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.length > 0;
const timestamp = value => text(value) && Number.isFinite(Date.parse(value));
function validModelURL(value) {
  if (!text(value) || value.length > 1024 || !value.startsWith('/models/') || !value.endsWith('.model3.json')) return false;
  try {
    const decoded = decodeURIComponent(value);
    return !/[\\:%?#\u0000-\u001f]/.test(decoded) && !decoded.slice(8).split('/').some(part => !part || part === '.' || part === '..');
  } catch { return false; }
}
function validImport(file, content) {
  const parsed = file.endsWith('.jsonl') ? content.split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line)) : JSON.parse(content);
  if (file.endsWith('memories.jsonl')) return parsed.every(value => record(value) && /^[0-9a-f-]{36}$/i.test(value.id)
    && text(value.content) && ['user_profile', 'projects', 'language_learning', 'coding_history', 'emotional_preferences', 'blocked_distractions', 'startup_tasks', 'robotics_design'].includes(value.category)
    && Number.isFinite(value.confidence) && value.confidence >= 0 && value.confidence <= 1
    && ['chat', 'manual', 'system', 'imported'].includes(value.source) && timestamp(value.createdAt)
    && (value.lastUsedAt === undefined || timestamp(value.lastUsedAt)));
  if (file.endsWith('tasks.json')) return Array.isArray(parsed) && parsed.every(value => record(value)
    && text(value.id) && text(value.title) && ['startup', 'study', 'workflow', 'project'].includes(value.kind)
    && typeof value.details === 'string' && typeof value.done === 'boolean' && timestamp(value.createdAt));
  if (file.endsWith('generated-profile.json')) {
    return record(parsed) && ['id', 'name', 'shortName', 'classification', 'affinity', 'familiarMotif', 'temperament', 'appearance', 'voiceStyle', 'memoryStyle', 'userNativeLanguage', 'greetingAerilonian', 'greetingEnglish', 'safetyBoundary'].every(key => text(parsed[key]))
      && record(parsed.origin) && parsed.origin.dimension === 'Dimension-7-Lyra' && text(parsed.origin.cityDistrict) && text(parsed.origin.homelandDescription)
      && parsed.nativeLanguage === 'Aerilonian' && timestamp(parsed.createdAt)
      && ['personalitySeed', 'knownLanguages', 'dailyWorkflows'].every(key => Array.isArray(parsed[key]) && parsed[key].every(text))
      && record(parsed.modeInstructions) && ['study', 'code', 'productivity', 'japanese', 'creative', 'support'].every(key => text(parsed.modeInstructions[key]));
  }
  const aliases = ['angleX', 'angleY', 'angleZ', 'bodyAngleX', 'eyeLOpen', 'eyeROpen', 'eyeBallX', 'eyeBallY', 'browLY', 'browRY', 'mouthOpen', 'mouthForm', 'breath'];
  return record(parsed) && Object.entries(parsed).every(([id, value]) => text(id) && id.length <= 200 && !/[\u0000-\u001f]/.test(id) && !['__proto__', 'constructor', 'prototype'].includes(id) && record(value)
    && Object.keys(value).every(key => ['modelUrl', 'voiceId', 'parameterMap'].includes(key))
    && (value.modelUrl === undefined || validModelURL(value.modelUrl))
    && (value.voiceId === undefined || /^[A-Za-z0-9_.:-]{1,200}$/.test(value.voiceId))
    && (value.parameterMap === undefined || (record(value.parameterMap) && Object.entries(value.parameterMap).every(([alias, parameter]) => aliases.includes(alias) && typeof parameter === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(parameter)))));
}

async function migrateLegacyData(legacyDirectory, userDataDirectory) {
  const sourceRoot = await fs.realpath(legacyDirectory);
  await fs.mkdir(userDataDirectory, { recursive: true });
  const destinationRoot = await fs.realpath(userDataDirectory);
  if (sourceRoot === destinationRoot) throw new Error('Select your previous CompanionOS project folder.');
  const result = { copied: [], skipped: [] };
  for (const file of MIGRATION_FILES) {
    try {
      const source = await fs.realpath(path.join(sourceRoot, file));
      if (!inside(sourceRoot, source)) throw new Error('Source escapes the selected folder.');
      const stat = await fs.stat(source);
      if (!stat.isFile() || stat.size > 64 * 1024 * 1024) throw new Error('Unsupported source file.');
      // Reject malformed records before introducing them into a working profile.
      const content = await fs.readFile(source, 'utf8');
      if (!validImport(file, content)) throw new Error('Invalid legacy data.');
      const destination = path.join(destinationRoot, file);
      await fs.mkdir(path.dirname(destination), { recursive: true });
      const parent = await fs.realpath(path.dirname(destination));
      if (!inside(destinationRoot, parent)) throw new Error('Destination escapes application data.');
      await fs.copyFile(source, destination, constants.COPYFILE_EXCL);
      result.copied.push(file);
    } catch (error) {
      const reason = error.code === 'EEXIST' ? 'already exists' : error.code === 'ENOENT' ? 'not found' : 'not imported: invalid or unsafe file';
      result.skipped.push({ file, reason });
    }
  }
  return result;
}

module.exports = { MIGRATION_FILES, migrateLegacyData };
