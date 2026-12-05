'use strict';

function isCompanionURL(value, origin) {
  try { return Boolean(origin) && new URL(value).origin === origin; } catch { return false; }
}

function mediaAllowed(permission, details = {}, consent = {}) {
  if (permission !== 'media') return false;
  const types = details.mediaTypes || (details.mediaType ? [details.mediaType] : []);
  return types.length > 0 && types.every(type => (
    type === 'audio' ? consent.microphone === true : type === 'video' && consent.camera === true
  ));
}

module.exports = { isCompanionURL, mediaAllowed };
