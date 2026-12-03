import { ext } from './ext.js';
import { sync } from './sync.js';

const DAY = 24 * 60;

ext.runtime.onInstalled.addListener(() => {
  ext.alarms.create('refresh', { periodInMinutes: DAY, delayInMinutes: DAY });
  sync();
});

ext.runtime.onStartup.addListener(() => sync());

ext.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'refresh') sync();
});

ext.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'sync') sync({ force: !!msg.force });
});

// Access granted from the popup: start the download.
ext.permissions.onAdded.addListener(() => sync({ force: true }));
