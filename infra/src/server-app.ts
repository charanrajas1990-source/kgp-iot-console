import { existsSync, readFileSync } from 'node:fs';
import { App, LegacyStackSynthesizer, Tags } from 'aws-cdk-lib';
import { NAME, serverSettings, ServerStack } from './server-stack.ts';

// The settings of this installation, made by `server.mjs init` and kept out of Git; -c key=value wins.
const file = new URL('../server.local.json', import.meta.url);
const saved = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown> : {};
const app = new App();
new ServerStack(app, NAME, serverSettings((k) => app.node.tryGetContext(k) ?? saved[k]), {
  stackName: NAME,
  env: { region: 'ap-south-1', ...(process.env.CDK_DEFAULT_ACCOUNT ? { account: process.env.CDK_DEFAULT_ACCOUNT } : {}) },
  description: 'KGP Inovation IoT console: one server with broker, data receiver and API. New resources only.',
  // No files are uploaded by the CDK, so its own helper stack (bootstrap) is not needed in the account.
  synthesizer: new LegacyStackSynthesizer(),
  terminationProtection: true,
});
Tags.of(app).add('project', 'kgp-console');
