import { test as setup } from '@playwright/test';
import { signIn } from './helpers.ts';

/** Signs in once per screen size and saves the session, so tests do not trip the sign-in rate limit. */
setup('sign in', async ({ page }, info) => {
  await signIn(page);
  await page.context().storageState({ path: `../../.data/e2e-state-${info.project.name}.json` });
});
