import { expect } from 'e2e';
import { test as desktopTest } from '@e2e-dev/desktop';
import { test } from '@e2e-dev/mobile';

test('show the attachment entry point in the installed app', { platforms: ['ios', 'android'] }, async ({ app, device, screen }) => {
  await device.installApp();
  await app.open();
  await expect(screen.getByRole('textbox', 'Describe what you want to build…')).toBeVisible();
  const attach = screen.getByRole('button', 'Attach a file');
  if (process.env.PROOF_PHASE !== 'before') await expect(attach).toBeVisible();
  await app.screenshot('native-composer');
});

desktopTest('show the attachment entry point in the Mac app', { platforms: ['macos'] }, async ({ app, screen }) => {
  await app.open();
  await expect(screen.getByRole('textbox', 'Describe what you want to build…')).toBeVisible();
  if (process.env.PROOF_PHASE !== 'before') await expect(screen.getByRole('button', 'Attach a file')).toBeVisible();
  await app.screenshot('native-composer');
});

const macFixture = process.env.PROOF_MAC_FIXTURE_NAME;
if (macFixture && process.env.PROOF_PHASE !== 'before') {
  desktopTest('select and remove the fixture in the Mac open panel', { platforms: ['macos'] }, async ({ app, screen }) => {
    await app.open();
    await screen.getByRole('button', 'Attach a file').tap();
    await screen.getByRole('treeitem', 'Downloads').tap();
    await screen.getByText(macFixture).tap();
    await expect(screen.getByTestId('attached-file-name')).toHaveText(macFixture);
    await app.screenshot('macos-file-selected');
    await screen.getByRole('button', 'Remove attachment').tap();
    await expect(screen.getByTestId('attached-file-name')).not.toBeVisible();
  });
}
