import { defineConfig } from 'e2e';
import { desktop } from '@e2e-dev/desktop';
import { htmlReporter } from '@e2e-dev/html-reporter';
import { mobile } from '@e2e-dev/mobile';
import { web } from '@e2e-dev/web';

const url = process.env.PROOF_WEB_URL;
const iosApp = process.env.PROOF_IOS_APP;
const androidApp = process.env.PROOF_ANDROID_APP;
const macApp = process.env.PROOF_MAC_APP;

export default defineConfig({
  targets: [
    ...(url ? [
      { name: 'web', engine: web({ viewport: { width: 1280, height: 800 } }), app: { url } },
      { name: 'phone-web', engine: web({ viewport: { width: 390, height: 844 } }), app: { url } },
    ] : []),
    ...(iosApp ? [
      { name: 'ios', engine: mobile({ platform: 'ios' }), app: { appPath: iosApp } },
    ] : []),
    ...(androidApp ? [
      { name: 'android', engine: mobile({ platform: 'android' }), app: { appPath: androidApp } },
    ] : []),
    ...(macApp ? [
      { name: 'macos', engine: desktop(), app: { appPath: macApp } },
    ] : []),
  ],
  reporters: ['list', 'junit', htmlReporter({ media: 'embed' })],
  video: 'on',
});
