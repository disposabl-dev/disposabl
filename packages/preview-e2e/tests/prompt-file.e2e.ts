import { expect } from 'e2e';
import { test } from '@e2e-dev/web';

test('exercise the prompt attachment flow', { platforms: ['web'] }, async ({ app, screen }) => {
  await app.open('/');
  const composer = screen.getByTestId('composer');
  const attach = screen.getByRole('button', 'Attach a file');
  await expect(composer).toBeVisible();
  await composer.fill('Build a meal planner from these notes');
  await app.screenshot('composer');

  if (process.env.PROOF_PHASE === 'before' && !(await attach.isVisible())) {
    await expect(attach).not.toBeVisible();
    return;
  }

  await expect(attach).toBeVisible();
  const name = screen.getByTestId('attached-file-name');
  const remove = screen.getByRole('button', 'Remove attachment');

  await attach.setInputFiles('fixtures/meal-plan.txt');
  await expect(name).toHaveText('meal-plan.txt');
  await expect(composer).toHaveValue('Build a meal planner from these notes');
  await app.screenshot('attached-file');

  await remove.tap();
  await expect(name).not.toBeVisible();
  await expect(composer).toHaveValue('Build a meal planner from these notes');

  await attach.setInputFiles('fixtures/meal-plan.txt');
  await expect(name).toHaveText('meal-plan.txt');
});
