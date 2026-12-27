import { test as setup } from '@playwright/test';
import { signIn, signInApprover } from './helpers.ts';

/** Signs in once per screen size and saves the session, so tests do not trip the sign-in rate limit. */
setup('sign in', async ({ page, baseURL }, info) => {
  await signInApprover(baseURL!);
  await signIn(page);
  await page.context().storageState({ path: `../../.data/e2e-state-${info.project.name}.json` });
});
